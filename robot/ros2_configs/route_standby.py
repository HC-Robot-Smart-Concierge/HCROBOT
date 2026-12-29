"""A volatile standby for one WSL drawn route. Only the motor watchdog can authorize takeover."""
import math
import re
import time
import uuid


def remaining_leg(points, index, pose):
    """Reject ambiguous progress instead of looking for the nearest branch of a loop."""
    a, b = points[index:index + 2]
    x, y, yaw = pose
    dx, dy = b["x"] - a["x"], b["y"] - a["y"]
    length = math.hypot(dx, dy)
    along = ((x - a["x"]) * dx + (y - a["y"]) * dy) / length
    cross = abs((x - a["x"]) * dy - (y - a["y"]) * dx) / length
    if not (0 <= along < length - .08 and cross <= .15 and math.isfinite(yaw)):
        return None
    return [dict(x=x, y=y, yaw=yaw), b]


class Standby:
    def __init__(self, runner):
        self.r = runner
        self.task = self.transfer = self.pulse = None
        self.seen = self.sequence = 0

    def clear(self):
        self.task = self.transfer = self.pulse = None

    def receive(self, msg, now, valid_route):
        r = self.r
        task, action, stamp = msg["payload"], msg["action"], msg.get("ts")
        mid = task.get("mission_id")
        if not isinstance(mid, str) or not re.fullmatch("[a-f0-9]{32}", mid):
            return "invalid_id"
        if action == "standby_end":
            if self.task and mid == self.task["mission_id"]:
                self.clear()
            return ""
        if (type(stamp) not in (int, float) or not -.25 <= time.time() - stamp <= .75
                or r.nav.controller != "wsl" or not r.nav.session or not r.nav.controller_epoch
                or r.endpoint_only or r.latest["state"] in ("STARTING", "RUNNING")
                or r.handoff or r.switch_at or not r.link.connected):
            return "standby_unavailable"
        if action == "standby_begin":
            if (self.task or not r.nav.stationary(now) or r.nav.blocked(now)
                    or (r.nav.node.pi_status or {}).get("route_standby") is not True):
                return "busy"
            if (task.get("map_id") != r.map_id or task.get("map_version") != r.map_version
                    or task.get("repeat_count") != 1 or not valid_route(task)
                    or r.nav.route_blocked(task["points"])
                    or r.db.execute("SELECT 1 FROM missions WHERE id=?", (mid,)).fetchone()):
                return "invalid_route"
            self.task, self.epoch, self.seen, self.sequence = task, r.nav.controller_epoch, now, 0
            return ""
        seq, index = task.get("seq"), task.get("index")
        if (not self.task or mid != self.task["mission_id"] or self.transfer
                or type(seq) is not int or seq <= self.sequence or now - self.seen > 1.5
                or type(index) is not int or not -1 <= index < len(self.task["points"]) - 1):
            return "expired"
        self.sequence, self.seen = seq, now
        self.pulse = (index, r.nav.session) if index >= 0 else None
        return ""

    def tick(self, now):
        if not self.task:
            return
        r = self.r
        nav = r.nav
        age = now - self.seen
        if (age > 6 or not r.link.connected or r.switch_at or not nav.session
                or r.latest["state"] in ("STARTING", "RUNNING")):
            return self.clear()
        if not self.transfer and (nav.controller != "wsl" or nav.controller_epoch != self.epoch):
            return self.clear()
        if age < 1.5:
            return
        if not self.pulse or nav.blocked(now):
            return self.clear()
        if not (nav.stationary(now) and abs(nav.node.measured_vx) <= .01
                and abs(nav.node.measured_wz) <= .03):
            return
        index, prior = self.pulse
        status = nav.node.pi_status or {}
        leg = remaining_leg(self.task["points"], index, nav.pose)
        if not leg or nav.route_blocked(leg) or nav.target_blocked(leg[0]):
            return self.clear()
        if self.transfer:
            if nav.controller == "wsl":
                return
            if (nav.controller != "pi" or nav.controller_epoch == self.epoch
                    or status.get("route_transfer") != self.transfer):
                return self.clear()
            task = self.task
            self.clear()
            r.start_transferred(task, index, leg, now)
        elif age <= 4 and status.get("route_timeout") == prior and not r.handoff:
            self.transfer = uuid.uuid4().hex
            r.handoff = (self.epoch, now + 4)
            r.link.publish_event("cmd/nav_motion", dict(
                command="set_controller", cmd_id=self.transfer, robot_id=r.link.robot_id,
                ts=time.time(), controller="pi", epoch=self.epoch,
                session=nav.session, route_timeout=prior))
