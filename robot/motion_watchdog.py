"""Watchdog lenh MQTT cho main.py tren Pi: dung motor khi mat lenh dieu khien.

Bridge laptop (lidar_ws_to_ros2.py), laptop_teleop_wasd.py deu gui lai lenh chay moi
~0.1 s. Neu laptop treo, mat mang, hoac script bi tat truoc khi kip gui "stop" thi
lenh cuoi (vd "drive:39:39") se duoc giu mai -> xe chay mat kiem soat. Watchdog nay
dung xe sau `timeout` giay khong co lenh chay moi.
"""


def is_stop_command(cmd: str) -> bool:
    cmd = cmd.strip().lower()
    if cmd in ("stop", "x", ""):
        return True
    if cmd.startswith("drive:"):
        parts = cmd.split(":")
        try:
            return int(float(parts[1])) == 0 and int(float(parts[2])) == 0
        except (IndexError, ValueError):
            return False
    return False


class MotionWatchdog:
    def __init__(self, timeout: float = 1.0):
        self.timeout = float(timeout)
        self.active = False
        self.last_cmd = 0.0

    def on_command(self, cmd: str, now: float) -> None:
        cmd = cmd.strip().lower()
        if cmd.startswith("speed:") or cmd.startswith("speed_"):
            return  # chi doi muc PWM, khong phai lenh chay
        if is_stop_command(cmd):
            self.active = False
        else:
            self.active = True
            self.last_cmd = now

    def should_stop(self, now: float) -> bool:
        if self.timeout <= 0 or not self.active:
            return False
        if now - self.last_cmd > self.timeout:
            self.active = False
            return True
        return False


class MotionLink:
    """Track remote delay separately from the motor watchdog. Owned by the motion lock."""

    def __init__(self):
        self.weak = False
        self._slow = self._good = 0
        self._last_bad = 0.0
        self._sample_at = None
        self._age_ms = None
        self.dropped = self.timeouts = self.disconnects = 0
        self.last_event = None
        self._event_no = 0

    def event(self, reason, now, wall_time):
        if reason == "watchdog":
            self.timeouts += 1
        elif reason == "disconnect":
            self.disconnects += 1
        elif reason == "delayed":
            self.dropped += 1
        self._event_no += 1
        self.last_event = {"id": self._event_no, "reason": reason, "ts": round(wall_time, 3)}
        if reason in ("watchdog", "disconnect", "delayed"):
            self.weak = True
            self._good = 0
            self._last_bad = now

    def observe(self, age, rtt_ms, now, *, ack_timed_out=False):
        # The Pi broker is local. Measure commands arriving from the laptop,
        # not the time to the local broker. RTT is optional and needs no clock sync.
        if not -0.25 <= age <= 10:
            return
        self._sample_at = now
        self._age_ms = round(max(0., age) * 1000)
        rtt = rtt_ms if isinstance(rtt_ms, (float, int)) and 0 <= rtt_ms <= 30000 else 0
        if ack_timed_out is True:
            self.weak = True
            self._good = 0
            self._last_bad = now
        elif age >= 0.20 or rtt >= 400:
            self._slow += 1
            self._good = 0
            self._last_bad = now
            if self._slow >= 2 or age >= 0.4 or rtt >= 800:
                self.weak = True
        else:
            self._slow = 0
            self._good = self._good + 1 if age < 0.15 and rtt < 300 else 0
            if self._good >= 5 and now - self._last_bad >= 5.0:
                self.weak = False

    def snapshot(self, now, pwm_limit):
        recent = self._sample_at is not None and now - self._sample_at <= 15
        return {
            "weak": self.weak, "age_ms": self._age_ms if recent else None,
            "dropped": self.dropped, "timeouts": self.timeouts, "disconnects": self.disconnects,
            "last_event": self.last_event, "pwm_limit": pwm_limit,
        }
