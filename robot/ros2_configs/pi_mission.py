"""One local endpoint or drawn route at a time, advanced by the ROS executor."""
import json
import math
import queue
import re
import sqlite3
import time
import uuid


ACTIVE = ("STARTING", "RUNNING")


def _valid_pose(p):
    return isinstance(p, dict) and all(
        type(p.get(k)) in (int, float) and -10000 <= p[k] <= 10000 for k in ("x", "y", "yaw"))


def _valid_route(target):
    points = target["points"]
    laps = target["repeat_count"]
    if not (isinstance(target["route_id"], str) and 1 <= len(target["route_id"]) <= 160
            and type(laps) is int and 1 <= laps <= 100 and isinstance(points, list)
            and 2 <= len(points) <= 200 and all(_valid_pose(p) for p in points)):
        return False
    xy = [(p["x"], p["y"]) for p in points]
    return (laps == 1 or xy[0] == xy[-1]) and all(a != b for a, b in zip(xy, xy[1:]))


class PiMission:
    def __init__(self, path, link, nav, map_id, map_version, *, endpoint_only=False, maps=None):
        if __package__:
            from .route_standby import Standby
        else:
            from route_standby import Standby
        self.standby = Standby(self)
        self.maps = maps
        self.sync_session = uuid.uuid4().hex
        self.switch_at = None
        self.handoff = None
        self.endpoint_only = endpoint_only
        self.link, self.nav = link, nav
        self.map_id, self.map_version = map_id, map_version
        self.inbox = queue.Queue(maxsize=16)
        self.db = sqlite3.connect(path)
        with self.db:
            self.db.execute("""CREATE TABLE IF NOT EXISTS missions (
                id TEXT PRIMARY KEY, target TEXT, state TEXT, detail TEXT, updated REAL)""")
            if "progress" not in {row[1] for row in self.db.execute("PRAGMA table_info(missions)")}:
                self.db.execute("ALTER TABLE missions ADD COLUMN progress TEXT")
            # A process restart loses the Nav2 action handle. Never reissue a motor task.
            self.db.execute("""UPDATE missions SET state='INTERRUPTED', detail='controller_restart',
                               updated=? WHERE state IN ('STARTING','RUNNING')""", (time.time(),))
        row = self.db.execute("SELECT * FROM missions ORDER BY rowid DESC LIMIT 1").fetchone()
        self.latest = self._record(row) if row else {"state": "IDLE"}
        self.session = self.pending = self.result = None
        self.guard = self.handle = self.cancel_future = None
        self.acks = []
        self.next_status = 0.0
        link.on_mission = self.enqueue

    @staticmethod
    def _record(row):
        return dict(mission_id=row[0], target=json.loads(row[1]), state=row[2],
                    detail=row[3], updated=row[4], progress=json.loads(row[5]) if row[5] else None)

    def enqueue(self, message):
        # Called on the Paho network thread. No ROS or SQLite calls here.
        try:
            self.inbox.put_nowait(message)
        except queue.Full:
            self._ack(message.get("cmd_id"), False, "queue_full")

    def _ack(self, cmd_id, ok, detail):
        self.link.publish_event("ack", dict(cmd_id=cmd_id, ok=ok, detail=detail, ts=time.time()))

    def _set(self, state, detail=""):
        self.latest.update(state=state, detail=detail, updated=time.time())
        with self.db:
            self.db.execute("UPDATE missions SET state=:state,detail=:detail,updated=:updated,progress=:progress "
                            "WHERE id=:mission_id", {**self.latest, "progress": json.dumps(self.latest["progress"])})
        self.next_status = 0.0

    def _map_command(self, msg, task, now):
        cmd = msg["cmd_id"]
        stamp = msg.get("ts")
        if (not self.maps or task.get("sync_session") != self.sync_session or
                type(stamp) not in (int, float) or not -1 <= time.time() - stamp <= 15):
            return self._ack(cmd, False, "expired")
        if self.latest["state"] in ACTIVE or not self.nav.stationary(now):
            return self._ack(cmd, False, "busy")
        try:
            if msg["action"] == "sync_map":
                self.maps.store(task)
                self.next_status = 0.0
                return self._ack(cmd, True, "stored")
            self.maps.select(task)
        except Exception as exc:
            self.nav.log_error(f"Map rejected: {exc}")
            return self._ack(cmd, False, "invalid_map")
        # Let the MQTT loop flush its ACK. The service supervisor restarts the
        # whole launch group, including both zone servers and localization.
        self.switch_at = time.monotonic() + 0.5
        self._ack(cmd, True, "restarting")

    def _set_controller(self, msg, task, now):
        cmd, stamp = msg["cmd_id"], msg.get("ts")
        epoch = getattr(self.nav, "controller_epoch", None)
        target = task.get("controller")
        if (not epoch or task.get("epoch") != epoch or task.get("sync_session") != self.sync_session
                or type(stamp) not in (float, int) or not -0.5 <= time.time() - stamp <= 3
                or target not in ("pi", "wsl") or target == self.nav.controller):
            return self._ack(cmd, False, "controller_changed")
        if self.latest["state"] in ACTIVE or not self.nav.stationary(now):
            return self._ack(cmd, False, "busy")
        # Serialize the handoff with mission submission. Only the motor driver
        # ACKs the original request, after braking and persisting the selection.
        self.handoff = (epoch, now + 4.0)
        self.next_status = 0.0
        self.link.publish_event("cmd/nav_motion", dict(
            command="set_controller", cmd_id=cmd, robot_id=self.link.robot_id, ts=stamp,
            controller=target, epoch=epoch, session=self.nav.session))

    def _receive(self, msg, now):
        cmd = msg.get("cmd_id")
        task = msg.get("payload")
        if not (isinstance(cmd, str) and cmd and isinstance(task, dict)
                and msg.get("robot_id") == self.link.robot_id):
            return
        if msg.get("action") in ("standby_begin", "standby_tick", "standby_end"):
            reason = self.standby.receive(msg, now, _valid_route)
            return self._ack(cmd, not reason, reason or "standby_ready")
        if msg.get("action") == "mission_lookup":
            # Read persisted outcomes even after another mission replaced latest.
            mid = task.get("mission_id")
            if not isinstance(mid, str) or not re.fullmatch("[a-f0-9]{32}", mid):
                return self._ack(cmd, False, "invalid_id")
            row = self.db.execute("SELECT state,detail,updated FROM missions WHERE id=?", (mid,)).fetchone()
            record = dict(mission_id=mid, state=row[0], detail=row[1], updated=row[2]) if row else None
            return self.link.publish_event("ack", dict(cmd_id=cmd, ok=True, ts=time.time(),
                detail="mission_lookup", mission_id=mid, record=record))
        if self.standby.task or self.switch_at is not None or self.handoff is not None:
            return self._ack(cmd, False, "busy")
        if msg.get("action") == "set_controller":
            return self._set_controller(msg, task, now)
        if msg.get("action") in ("sync_map", "activate_map"):
            return self._map_command(msg, task, now)
        if self.endpoint_only and msg.get("action") != "navigate_endpoint":
            return self._ack(cmd, False, "endpoint_only")
        if msg.get("action") not in ("navigate_endpoint", "follow_route", "resume_route"):
            return
        if getattr(self.nav, "controller", None) == "wsl":
            return self._ack(cmd, False, "wsl_exclusive")
        mid = task.get("mission_id")
        ts = msg.get("ts")
        if not isinstance(ts, (float, int)) or not -1 <= time.time() - ts <= 5:
            return self._ack(cmd, False, "expired")
        if not isinstance(mid, str) or not re.fullmatch("[a-f0-9]{32}", mid):
            return self._ack(cmd, False, "invalid_id")
        if task.get("map_id") != self.map_id or task.get("map_version") != self.map_version:
            return self._ack(cmd, False, "map_mismatch")
        resume = msg["action"] == "resume_route"
        route = msg["action"] in ("follow_route", "resume_route")
        fields = ("route_id", "points", "repeat_count") if route else ("x", "y", "yaw")
        target = {k: task.get(k) for k in ("map_id", "map_version", *fields)}
        if not (_valid_route(target) if route else _valid_pose(target)):
            return self._ack(cmd, False, "invalid_target")
        row = self.db.execute("SELECT * FROM missions WHERE id=?", (mid,)).fetchone()
        if row:
            old = self._record(row)
            if old["target"] != target:
                return self._ack(cmd, False, "id_conflict")
            if old["state"] == "STARTING":
                if cmd not in self.acks:
                    self.acks.append(cmd)
                return
            return self._ack(cmd, old["state"] in ("RUNNING", "SUCCEEDED"), old["state"])
        if self.latest["state"] in ACTIVE:
            return self._ack(cmd, False, "busy")
        if route and (resume or self.maps is not None) and (
                not self.nav.stationary(now) or getattr(self.nav, "controller", None) != "pi"):
            return self._ack(cmd, False, "busy")
        progress = dict(lap=1, point_index=0) if route else None
        if resume:
            # Accept no client-supplied index. Only the newest local durable mission can be resumed.
            old = self.latest.get("progress") or {}
            index, lap = old.get("point_index"), old.get("lap")
            if (self.latest["state"] != "INTERRUPTED" or not task.get("resume_from")
                    or task["resume_from"] != self.latest.get("mission_id")
                    or self.latest.get("target") != target
                    or type(index) is not int or not 0 <= index < len(target["points"])
                    or type(lap) is not int or not 1 <= lap <= target["repeat_count"]):
                return self._ack(cmd, False, "checkpoint_changed")
            # point_index is the destination of the unfinished leg. Re-enter via Nav2
            # at its confirmed start, keeping the same anchor across another restart.
            anchor = index if old.get("rejoining") else max(0, index - 1)
            if anchor + 1 >= len(target["points"]):
                return self._ack(cmd, False, "checkpoint_changed")
            progress = dict(lap=lap, point_index=anchor, rejoining=True)
        reason = self.nav.blocked(now) or (self.nav.route_blocked(target["points"]) if route
                                           else self.nav.target_blocked(target))
        if route and not reason:
            reason = self.nav.target_blocked(target["points"][progress["point_index"]])
        session = task.get("session")
        if reason or not session or session != self.nav.session:
            return self._ack(cmd, False, reason or "stopped")
        with self.db:
            self.db.execute("INSERT INTO missions (id,target,state,detail,updated,progress) VALUES (?,?,?,?,?,?)",
                            (mid, json.dumps(target), "STARTING", "", time.time(), json.dumps(progress)))
        self.latest = dict(mission_id=mid, target=target, state="STARTING", updated=time.time(), progress=progress)
        self.session = session
        self.acks = [cmd]
        self.next_status = 0.0
        self.started = now
        if route:
            start = progress["point_index"]
            first, second = target["points"][start:start + 2]
            heading = math.atan2(second["y"] - first["y"], second["x"] - first["x"])
            self.pending = self.nav.submit({**first, "yaw": heading})
        else:
            self.pending = self.nav.submit(target)

    def start_transferred(self, task, index, leg, now):
        mid = task["mission_id"]
        target = {k: task[k] for k in ("map_id", "map_version", "route_id", "points", "repeat_count")}
        progress = dict(lap=1, point_index=index, transferred=True, workflow_run=task.get("workflow_run"),
                        step_offset=task.get("step_offset"))
        with self.db:
            self.db.execute("INSERT INTO missions (id,target,state,detail,updated,progress) VALUES (?,?,?,?,?,?)",
                            (mid, json.dumps(target), "STARTING", "", time.time(), json.dumps(progress)))
        self.latest = dict(mission_id=mid, target=target, state="STARTING", updated=time.time(), progress=progress)
        self.session = self.nav.session
        self._next_leg(now, leg)

    def _next_leg(self, now, transferred_leg=None):
        self._clear_leg()
        progress = self.latest["progress"]
        progress.pop("rejoining", None)
        target = self.latest["target"]
        points = target["points"]
        index = progress["point_index"] + 1
        if index == len(points):
            if progress["lap"] == target["repeat_count"]:
                return self._finish("SUCCEEDED", "succeeded")
            # The validated closing segment has already returned to the first point.
            progress["lap"] += 1
            index = 1
        self.link.nav_session = None
        self.nav.brake()
        self.result = None
        progress["point_index"] = index
        leg = transferred_leg or points[index-1:index+1]
        reason = self.nav.route_blocked(leg)
        if reason:
            return self._finish("FAILED", reason)
        self._set("RUNNING")
        self.started = now
        final = index == len(points) - 1
        if hasattr(self.nav, "new_route_guard"):
            self.guard = self.nav.new_route_guard(leg, final)
            if self.guard.obstructed(now):
                # Already braked between legs. No new action to cancel.
                self.guard.hold(now)
                return
        self.pending = self.nav.follow_leg(leg, final=final)

    def _clear_leg(self):
        if self.guard is not None:
            self.guard.close()
        self.guard = self.handle = self.cancel_future = None

    def _hold_leg(self, now, *, cancel):
        self.link.nav_session = None
        self.nav.brake()
        self.guard.hold(now)
        self.next_status = 0.0
        if cancel:
            self.cancel_future = self.handle.cancel_goal_async()
        else:
            self.handle = self.result = None

    def _wait_for_leg(self, now):
        since = self.guard.wait_at
        if self.cancel_future is not None:
            if not self.cancel_future.done() or not self.result.done():
                if now - since > 4:
                    self._finish("FAILED", "cancel_timeout")
                return
            reply = self.cancel_future.result()
            # A STOP from another source must never be treated as permission
            # to move again. Only our own acknowledged cancellation can resume.
            if (reply.return_code != 0 or not any(
                    bytes(g.goal_id.uuid) == bytes(self.handle.goal_id.uuid) for g in reply.goals_canceling)
                    or self.nav.outcome(self.result.result()) != "CANCELED"):
                return self._finish("CANCELED", "stopped")
            self.handle = self.result = self.cancel_future = None
        if not self.nav.braked_since(now, since):
            if now - since > 4:
                self._finish("FAILED", "brake_unconfirmed")
            return
        phase = self.guard.phase
        path = self.guard.poll(now)
        if phase != self.guard.phase:
            self.next_status = 0.0
        if path is not None:
            self.started = now
            self.pending = self.nav.follow_samples(path)

    def _finish(self, state, detail):
        # Close the velocity gate BEFORE canceling the action, even if the server is gone.
        self.link.nav_session = None
        self._clear_leg()
        try:
            self.nav.stop()
        except Exception as exc:
            self.nav.log_error(f"Nav2 stop: {exc}")
        self.pending = self.result = self.session = None
        self._set(state, detail)
        for cmd in self.acks:
            self._ack(cmd, False, detail)
        self.acks.clear()

    def _advance(self, now):
        if self.session != self.nav.session:
            return self._finish("CANCELED", "stopped")
        reason = self.nav.blocked(now)
        if reason == "undervoltage":
            return self._finish("INTERRUPTED", reason)
        if reason or not self.link.connected:
            return self._finish("FAILED", reason or "local_control_offline")
        progress = self.latest["progress"]
        if progress:
            if progress["point_index"] and not self.nav.follow_ready():
                return self._finish("FAILED", "follow_path_offline")
            if self.guard is not None:
                if self.nav.controller != "pi":
                    return self._finish("CANCELED", "stopped")
                if self.guard.wait_at is not None:
                    return self._wait_for_leg(now)
            if now - self.started > 120:
                return self._finish("FAILED", "route_timeout")
        if self.pending is not None:
            if not self.pending.done():
                if now - self.started > 4:
                    self._finish("FAILED", "nav2_timeout")
                return
            handle = self.pending.result()
            self.pending = None
            if not handle.accepted:
                return self._finish("FAILED", "nav2_rejected")
            self.handle = handle
            self.result = handle.get_result_async()
            if self.guard is not None and not self.result.done() and self.guard.obstructed(now):
                return self._hold_leg(now, cancel=True)
            if self.latest["state"] == "STARTING":
                self._set("RUNNING")
            self.link.nav_session = self.session
            for cmd in self.acks:
                self._ack(cmd, True, "RUNNING")
            self.acks.clear()
        if self.result.done():
            response = self.result.result()
            state = self.nav.outcome(response)
            if self.guard is not None and state == "FAILED" and self.nav.collision_abort(response):
                return self._hold_leg(now, cancel=False)
            if state == "SUCCEEDED" and progress:
                if (self.guard is not None and self.guard.detour_used
                        and math.dist(self.nav.pose[:2], self.guard.samples[-1][:2]) > 0.30):
                    return self._finish("FAILED", "leg_not_reached")
                return self._next_leg(now)
            self._finish(state, state.lower())
        elif self.guard is not None and self.guard.obstructed(now):
            self._hold_leg(now, cancel=True)

    def tick(self):
        now = time.monotonic()
        if self.handoff is not None:
            previous, deadline = self.handoff
            if (self.nav.controller_epoch and self.nav.controller_epoch != previous) or now >= deadline:
                self.handoff = None
                self.next_status = 0.0
        if self.switch_at is not None and now >= self.switch_at:
            raise SystemExit(42)
        try:
            if self.latest["state"] in ACTIVE:
                self._advance(now)
            if not self.inbox.empty():
                self._receive(self.inbox.get_nowait(), now)
            if self.inbox.empty():
                self.standby.tick(now)
        except Exception as exc:
            if self.latest["state"] in ACTIVE:
                self._finish("FAILED", "controller_error")
            self.standby.clear()
            self.nav.log_error(str(exc))
        if now >= self.next_status and self.link.connected:
            # Repeat the last durable result so a new backend session catches up.
            self.link.publish_event("mission/status", dict(
                **self.latest, robot_id=self.link.robot_id, ts=time.time(), map_id=self.map_id,
                map_version=self.map_version, session=self.nav.session, pose=self.nav.pose,
                standby_route=(self.standby.task or {}).get("route_id"),
                mission_lookup=True, endpoint_only=self.endpoint_only, route_recovery=not self.endpoint_only,
                avoidance=self.guard.status(now) if self.guard is not None else None,
                follow_path_ready=not self.endpoint_only and self.nav.follow_ready(),
                map_sync=dict(versions=self.maps.versions, sync_session=self.sync_session,
                              controller=getattr(self.nav, "controller", None),
                              epoch=getattr(self.nav, "controller_epoch", None),
                              switching=self.handoff is not None,
                              stationary=self.nav.stationary(now) and self.switch_at is None and not self.handoff)
                if self.maps else None,
                blocked=self.nav.blocked(now)))
            self.next_status = now + 1.0

    def close(self):
        if self.latest["state"] in ACTIVE:
            self._finish("INTERRUPTED", "shutdown")
        self.db.close()


def free_cell(grid, x, y):
    info = grid.info
    origin = info.origin
    angle = 2 * math.atan2(origin.orientation.z, origin.orientation.w)
    dx, dy = x - origin.position.x, y - origin.position.y
    if not info.resolution > 0:
        return False
    col = math.floor((math.cos(angle) * dx + math.sin(angle) * dy) / info.resolution)
    row = math.floor((-math.sin(angle) * dx + math.cos(angle) * dy) / info.resolution)
    return (0 <= col < info.width and 0 <= row < info.height
            and 0 <= grid.data[row * info.width + col] < 99)
