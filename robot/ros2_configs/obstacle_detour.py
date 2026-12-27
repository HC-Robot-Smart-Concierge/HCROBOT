"""Plan a short way round an obstacle and back onto the drawn route (no ROS).

LiDAR obstacles come from Nav2's global costmap. Sonar also sees things below or above the
LiDAR plane, so its close readings are added as blocked discs before planning.
"""
import heapq
import math
import time

from robot_geometry import COLLISION_MARGIN_M, HALF_LENGTH_M, HALF_WIDTH_M, TURN_CLEARANCE_RADIUS_M

INSCRIBED = 99              # OccupancyGrid value where the body would touch an obstacle
LETHAL = 100                # obstacle or keepout zone
START_ESCAPE_M = 0.20       # the robot may already stand inside the inflated ring
REJOIN_MIN_M = 0.60
REJOIN_MAX_M = 3.0
REJOIN_STEP_M = 0.20
REJOIN_CLEARANCE_M = 0.30   # past the last blocked sample
MIN_PATH_M = 0.35           # Nav2 counts anything closer as already arrived
MAX_PATH_M = 6.0
COST_WEIGHT = 4.0
TURN_COST = 0.35            # in grid cells, prefer fewer bends on similar-cost paths
SONAR_RANGE_CM = {'front': 60.0, 'left': 30.0, 'right': 30.0, 'rear': 30.0}
SONAR_MOUNT = {'front': (0.0, HALF_LENGTH_M), 'rear': (math.pi, HALF_LENGTH_M),
               'left': (math.pi / 2, HALF_WIDTH_M), 'right': (-math.pi / 2, HALF_WIDTH_M)}
SONAR_ESCAPE_M = 0.07       # a close echo is never crossed, only left behind
SONAR_RADIUS_M = HALF_WIDTH_M + COLLISION_MARGIN_M
SONAR_NEAR_COST = 60        # inside the turning circle of an echo: avoid when there is room
SONAR_HALF_CONE = math.radians(15)
FRONT_RESUME_MARGIN_CM = 2.0


def front_obstacle_blocked(snapshot, lidar_front_cm=None, *, fallback_limit_cm=None):
    """Test only the front clearance before retrying forward motion."""
    snapshot = snapshot if isinstance(snapshot, dict) else {}
    distance = (snapshot.get('sonar') or {}).get('front')
    limit = (snapshot.get('thresholds') or {}).get('forward')
    if limit is None:
        limit = fallback_limit_cm
    if limit is None:
        return False
    return any(gap is not None and gap <= limit + FRONT_RESUME_MARGIN_CM
               for gap in (distance, lidar_front_cm))


def sonar_discs(snapshot, pose):
    """World (x, y, radius) areas the body centre must avoid because of a close sonar echo."""
    discs = []
    x, y, yaw = pose
    sonar = (snapshot.get('sonar') or {}) if isinstance(snapshot, dict) else {}
    for side, (bearing, body) in SONAR_MOUNT.items():
        distance = sonar.get(side)
        if distance is None or distance > SONAR_RANGE_CM[side]:
            continue
        mount_x, mount_y = x + body * math.cos(yaw + bearing), y + body * math.sin(yaw + bearing)
        for spread in (-SONAR_HALF_CONE, 0.0, SONAR_HALF_CONE):
            angle = yaw + bearing + spread
            discs.append((mount_x + distance / 100 * math.cos(angle),
                          mount_y + distance / 100 * math.sin(angle), SONAR_RADIUS_M))
    return discs


class DetourGrid:
    def __init__(self, grid, discs):
        info, q = grid.info, grid.info.origin.orientation
        self.w, self.h, self.res = info.width, info.height, info.resolution
        self.ox, self.oy, self.data = info.origin.position.x, info.origin.position.y, grid.data
        yaw = math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z))
        self.cos, self.sin = math.cos(yaw), math.sin(yaw)
        self.sonar, self.sonar_near = set(), set()
        for x, y, radius in discs:
            cx, cy = self.cell(x, y)
            n = math.ceil(TURN_CLEARANCE_RADIUS_M / self.res)
            self.sonar_near.update((cx + i, cy + j) for i in range(-n, n + 1) for j in range(-n, n + 1)
                                   if math.hypot(i, j) * self.res <= TURN_CLEARANCE_RADIUS_M)
            self.sonar.update((cx + i, cy + j) for i in range(-n, n + 1) for j in range(-n, n + 1)
                              if math.hypot(i, j) * self.res <= radius)

    def cell(self, x, y):
        dx, dy = x - self.ox, y - self.oy
        return (math.floor((self.cos * dx + self.sin * dy) / self.res),
                math.floor((-self.sin * dx + self.cos * dy) / self.res))

    def center(self, cell):
        a, b = (cell[0] + .5) * self.res, (cell[1] + .5) * self.res
        return self.ox + self.cos * a - self.sin * b, self.oy + self.sin * a + self.cos * b

    def value(self, cell):
        """Cost 0..100; None for unknown or outside the map."""
        if not (0 <= cell[0] < self.w and 0 <= cell[1] < self.h):
            return None
        value = self.data[cell[1] * self.w + cell[0]]
        if value < 0:
            return None
        if cell in self.sonar:
            return max(value, INSCRIBED)
        return max(value, SONAR_NEAR_COST) if cell in self.sonar_near else value

    def free(self, cell):
        value = self.value(cell)
        return value is not None and value < INSCRIBED

    def search(self, start, goal, *, deadline=None):
        """A* over free cells; inscribed cells only next to the start. Lethal cells never."""
        def heuristic(cell):
            return math.hypot(cell[0] - goal[0], cell[1] - goal[1])

        escape, limit = START_ESCAPE_M / self.res, MAX_PATH_M / self.res
        initial = self.value(start)
        if initial is None or initial >= LETHAL:
            return None
        best, came, travelled = {start: 0.0}, {}, {start: 0.0}
        queue, closed = [(heuristic(start), start)], set()
        while queue:
            if deadline is not None and time.monotonic() >= deadline:
                return None
            _, cell = heapq.heappop(queue)
            if cell == goal:
                path = [cell]
                while cell in came:
                    cell = came[cell]
                    path.append(cell)
                return path[::-1]
            if cell in closed:
                continue
            closed.add(cell)
            prev = came.get(cell)
            for i, j in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)):
                nxt = (cell[0] + i, cell[1] + j)
                value = self.value(nxt)
                if nxt in closed or value is None or value >= LETHAL:
                    continue
                allowed = SONAR_ESCAPE_M / self.res if nxt in self.sonar else escape
                if value >= INSCRIBED and math.hypot(nxt[0] - start[0], nxt[1] - start[1]) > allowed:
                    continue
                # A diagonal cannot squeeze between the corners of blocked cells.
                if i and j and (not self.free((cell[0] + i, cell[1]))
                                or not self.free((cell[0], cell[1] + j))):
                    continue
                step = math.hypot(i, j)
                length = travelled[cell] + step
                cost = best[cell] + step * (1 + COST_WEIGHT * value / 100)
                if prev is not None and (cell[0] - prev[0], cell[1] - prev[1]) != (i, j):
                    cost += TURN_COST
                if length + heuristic(nxt) <= limit and cost < best.get(nxt, math.inf):
                    best[nxt], came[nxt], travelled[nxt] = cost, cell, length
                    heapq.heappush(queue, (cost + heuristic(nxt), nxt))
        return None


def _blocked_until(area, cells, lengths, begin):
    """Route length where the first obstacle ahead ends (`begin` when nothing is seen)."""
    end = begin
    for i, cell in cells.items():
        if area.free(cell):
            continue
        # Right beside the robot, the inflated ring is expected; it is not yet the obstacle.
        if end > begin and lengths[i] - end > REJOIN_CLEARANCE_M:
            break
        end = lengths[i]
    return end


def plan_detour(grid, pose, samples, lengths, progress, snapshot=None, *, deadline=None):
    """(path samples, rejoin index), or None when there is no safe way round yet."""
    area = DetourGrid(grid, sonar_discs(snapshot, pose))
    begin = lengths[progress]
    cells = {i: area.cell(*samples[i][:2]) for i in range(progress, len(samples))
             if lengths[i] - begin <= REJOIN_MAX_M}
    start, blocked = area.cell(*pose[:2]), _blocked_until(area, cells, lengths, begin)
    earliest = max(begin + REJOIN_MIN_M, blocked + (REJOIN_CLEARANCE_M if blocked > begin else 0))
    last = -math.inf
    for i, cell in cells.items():
        if deadline is not None and time.monotonic() >= deadline:
            return None
        is_end = i == len(samples) - 1
        if not area.free(cell) or lengths[i] <= blocked or math.dist(pose[:2], samples[i][:2]) < MIN_PATH_M:
            continue
        if not is_end and (lengths[i] < earliest or lengths[i] - last < REJOIN_STEP_M):
            continue
        last = lengths[i]
        path = area.search(start, cell, deadline=deadline)
        if path is None:
            continue
        # Keep the checked bends. Dropping every other cell can cut a corner
        # directly through an obstacle even though the A* path was clear.
        points = [tuple(pose[:2])] + [area.center(c) for c in path[1:-1]] + [tuple(samples[i][:2])]
        poses = [(a[0], a[1], math.atan2(b[1] - a[1], b[0] - a[0]), -1) for a, b in zip(points, points[1:])]
        return poses + [(points[-1][0], points[-1][1], samples[i][2], -1)], i
    return None
