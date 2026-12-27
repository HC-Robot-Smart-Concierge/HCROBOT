"""Local, non-blocking avoidance for one Pi FollowPath leg. No motor commands here."""
from bisect import bisect_right
from concurrent.futures import ThreadPoolExecutor
import math
import os
import time
import uuid

from drawn_route import advance, arc_lengths, densify
from obstacle_detour import DetourGrid, front_obstacle_blocked, plan_detour, sonar_discs
from robot_geometry import TURN_CLEARANCE_RADIUS_M
from sonar_escape import pi_sonar_snapshot


# Keep the ROS executor free to process a STOP, sensor updates and action results.
_PLANNER = ThreadPoolExecutor(max_workers=1, thread_name_prefix="pi-detour")
LOOKAHEAD_M = 0.85
RETRY_SEC = 5.0
CLEAR_SEC = 1.0
PLAN_BUDGET_SEC = 0.8


def timings():
    observe = float(os.getenv("HCROBOT_PI_OBSERVE_SEC", "5"))
    detour = float(os.getenv("HCROBOT_PI_DETOUR_SEC", "15"))
    if not 1 <= observe < detour <= 300:
        raise ValueError("Require 1 <= HCROBOT_PI_OBSERVE_SEC < HCROBOT_PI_DETOUR_SEC <= 300")
    return observe, detour


def leg_samples(leg, final):
    targets = [dict(target_x=p["x"], target_y=p["y"]) for p in leg]
    if final:
        targets[-1]["target_yaw"] = leg[-1]["yaw"]
    return densify(targets)


def _distance(v):
    return type(v) in (float, int) and math.isfinite(v) and v >= 0


def _corridor_clear(nav, path, snapshot):
    """Check the entire polyline, including joins, on the latest three grids."""
    grids = (DetourGrid(nav.costmap, sonar_discs(snapshot, nav.pose)),
             DetourGrid(nav.static_map, []), DetourGrid(nav.keepout, []))
    spacing = min(g.res for g in grids) / 2
    x, y = nav.pose[:2]
    for point in path:
        dx, dy = point[0] - x, point[1] - y
        steps = max(1, math.ceil(math.hypot(dx, dy) / spacing))
        for i in range(steps + 1):
            px, py = x + dx * i / steps, y + dy * i / steps
            if not all(g.free(g.cell(px, py)) for g in grids):
                return False
        x, y = point[:2]
    return True


def _turning_space(nav, path):
    """Reject a new shortcut if the body could sweep into unknown space or a wall.

    Nav2 inflates the laser layer, but a separate keepout mask may have no inflation.
    A value of 99 in the costmap is already inflated and checked by _corridor_clear.
    """
    for raw, limit in ((nav.keepout, 99), (nav.static_map, 99), (nav.costmap, 100)):
        grid = DetourGrid(raw, [])
        radius = TURN_CLEARANCE_RADIUS_M / grid.res
        margin = math.ceil(radius)
        spans = [(dy, math.ceil(math.sqrt(max(0, radius**2 - max(0, abs(dy)-1)**2))))
                 for dy in range(-margin, margin + 1)]
        for x, y in {grid.cell(*p[:2]) for p in path}:
            if min(x, y, grid.w - 1 - x, grid.h - 1 - y) < margin:
                return False
            for dy, dx in spans:
                center = (y + dy) * grid.w + x
                row = grid.data[center-dx:center+dx+1]
                if min(row) < 0 or max(row) >= limit:
                    return False
    return True


class RouteAvoidance:
    """Only the current leg may change. Its endpoint, yaw and lap stay immutable."""

    def __init__(self, nav, leg, final, delays):
        self.nav = nav
        self.observe, self.detour_after = delays
        self.samples = leg_samples(leg, final)
        self.lengths = arc_lengths(self.samples)
        self.index = 0
        self.wait_at = self.clear_at = self.job = None
        self.phase = self.obstacle_id = None
        self.rejoin = None
        self.detour_used = False
        self.failures = 0
        self.last_failure_index = None

    def close(self):
        if self.job is not None:
            self.job.cancel()
            self.job = None

    def status(self, now):
        if not self.phase:
            return None
        elapsed = 0 if self.wait_at is None else max(0, int(now - self.wait_at))
        return dict(phase=self.phase, obstacle_id=self.obstacle_id, elapsed_sec=elapsed,
                    observe_sec=self.observe, detour_sec=self.detour_after)

    def snapshot(self, now):
        n = self.nav.node
        # Sensor telemetry is sent at 2 Hz. LocalNav2.blocked independently
        # checks the age of the ESP32 measurement inside the latest packet.
        return pi_sonar_snapshot(n.pi_status, now - n.pi_status_time, max_age=0.8)

    def _front_clear(self, snapshot):
        if not snapshot or not _distance(snapshot["sonar"].get("front")):
            return False
        if not _distance(snapshot["thresholds"].get("forward")):
            return False
        return not front_obstacle_blocked(snapshot, self.nav.node.last_clearances.get("front"))

    def _sides_clear(self, snapshot):
        # Turning sweeps both sides. A missing echo is not evidence of clearance.
        if not snapshot:
            return False
        lidar = self.nav.node.last_clearances
        sonar, thresholds = snapshot["sonar"], snapshot["thresholds"]
        for side in ("left", "right"):
            values = sonar.get(side), lidar.get(side), thresholds.get(side)
            if not all(map(_distance, values)) or min(values[:2]) <= values[2] + 2:
                return False
        turn = thresholds.get("turn_clearance")
        return (_distance(turn) and _distance(lidar.get("turn")) and lidar["turn"] > 2
                and all(_distance(sonar.get(k)) and sonar[k] > turn + 2 for k in ("front", "rear")))

    def _ahead(self):
        end = bisect_right(self.lengths, self.lengths[self.index] + LOOKAHEAD_M, lo=self.index)
        return self.samples[self.index:end]

    def obstructed(self, now):
        self.index = advance(self.samples, self.nav.pose[:2], self.index, lookahead=6, max_offset=0.35)
        if self.rejoin is not None and self.index >= self.rejoin:
            self.rejoin = self.phase = None
        snapshot = self.snapshot(now)
        return not self._front_clear(snapshot) or not _corridor_clear(self.nav, self._ahead(), snapshot)

    def hold(self, now):
        self.close()
        self.phase, self.obstacle_id = "observing", uuid.uuid4().hex
        self.wait_at, self.clear_at, self.retry_at = now, None, now + self.detour_after
        self.wait_pose = tuple(self.nav.pose)
        self.sides_since = None
        if self.last_failure_index is None or self.index > self.last_failure_index + 2:
            self.failures = 0
        self.last_failure_index = self.index
        self.failures += 1

    def _resume(self):
        self.close()
        self.wait_at = self.clear_at = None
        self.phase = "detouring" if self.rejoin is not None else None
        return self.samples[self.index:]

    def _retry(self, now):
        self.close()
        self.phase, self.retry_at = "waiting", now + RETRY_SEC

    def poll(self, now):
        """Called only after confirmed brake and termination of the previous action."""
        elapsed = now - self.wait_at
        snapshot = self.snapshot(now)
        if elapsed >= self.observe:
            if self.phase == "observing":
                self.phase = "checking"
            if not self._sides_clear(snapshot):
                self.sides_since = None
            elif self.sides_since is None:
                self.sides_since = now

        # Wait for a new obstacle map after the brake. Do not bridge a pose jump.
        nav = self.nav
        located = (nav.cost_at > self.wait_at and math.dist(self.wait_pose[:2], nav.pose[:2]) <= 0.20
                   and math.dist(nav.pose[:2], self.samples[self.index][:2]) <= 0.30)
        clear = located and self._front_clear(snapshot)
        if clear and _corridor_clear(nav, self._ahead(), snapshot):
            self.close()
            if self.clear_at is None:
                self.clear_at = now
            # Never launch a detour while a recently cleared path is settling.
            if self.failures <= 2:
                if now - self.clear_at >= CLEAR_SEC and nav.cost_at > self.clear_at:
                    return self._resume()
                return None
        else:
            self.clear_at = None
        if now < self.retry_at:
            return None
        if (not clear or self.sides_since is None or now - self.sides_since < CLEAR_SEC
                or self.rejoin is not None or self.failures > 2):
            self._retry(now)
            return None
        if self.job is None:
            self.phase = "planning"
            self.plan_pose = tuple(nav.pose)
            self.plan_at = now
            self.job = _PLANNER.submit(plan_detour, nav.costmap, self.plan_pose, self.samples,
                                       self.lengths, self.index, snapshot,
                                       deadline=time.monotonic() + PLAN_BUDGET_SEC)
            return None
        if not self.job.done():
            return None
        candidate = self.job.result()
        self.job = None
        if candidate and now - self.plan_at < 1.5 and math.dist(self.plan_pose[:2], nav.pose[:2]) < 0.08:
            path, rejoin = candidate
            # Keep every checked A* bend and append only the remainder of this SAME leg.
            if _corridor_clear(nav, path, snapshot) and _turning_space(nav, path):
                self.samples = path + self.samples[rejoin+1:]
                self.lengths = arc_lengths(self.samples)
                self.index, self.rejoin = 0, len(path) - 1
                self.detour_used = True
                self.last_failure_index = None
                return self._resume()
        self._retry(now)
        return None
