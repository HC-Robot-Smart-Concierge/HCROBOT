"""Estimate Pi time for new commands only. Called under the MQTT bridge lock."""

import math
import time
import uuid


class CommandClock:
    MAX_RTT = 0.180
    MAX_SKEW = 30.0
    REFRESH = 5.0
    TTL = 12.0
    SENSOR_TTL = 2.0

    def __init__(self, *, required=False):
        self.pending = None
        self.last_sensor = None
        self.next_probe = 0.0
        self.required = required
        self.sample = None
        self.anchor = None

    def observe(self, stamp, now):
        """Only a live sensor frame can trigger a probe. Its timestamp never sets the clock."""
        if not self._valid(stamp):
            return None
        if self.last_sensor is not None and now - self.last_sensor > self.SENSOR_TTL:
            self._invalidate()
        self.last_sensor = now
        if abs(stamp - time.time()) > 0.20:
            self.required = True
        if self.anchor is not None:
            # Detect a Pi clock step. An old/queued sample can only suspend correction.
            if not -0.5 <= stamp - (now + self.anchor) <= self.MAX_RTT + 0.02:
                self._invalidate()
        if now < self.next_probe:
            return None
        key = "clock-" + uuid.uuid4().hex
        self.pending = (key, now)
        self.next_probe = now + 0.5
        return key

    def _invalidate(self):
        self.pending = self.sample = self.anchor = None
        self.next_probe = 0.0

    @staticmethod
    def _valid(stamp):
        return type(stamp) in (float, int) and 0 < stamp < 1e11 and math.isfinite(stamp)

    def acknowledge(self, key, stamp, now):
        if not self.pending or self.pending[0] != key:
            return
        _, sent = self.pending
        self.pending = None
        if not self._valid(stamp) or not 0 <= now - sent <= self.MAX_RTT:
            return
        skew = abs(stamp - time.time())
        if skew > 0.20:
            self.required = True
        if skew > self.MAX_SKEW:
            self._invalidate()
            return
        # Pi stamped its reply between send and receipt. Use the *lower* bound
        # (including rounding) so return-path latency never extends command life.
        low, high = stamp - now - 0.002, stamp - sent + 0.002
        previous = self.sample
        self.sample = (now, low, high)
        if (previous and 0 < now - previous[0] <= self.TTL
                and max(previous[1], low) <= min(previous[2], high)):
            self.anchor = max(previous[1], low)
            self.next_probe = now + self.REFRESH
        else:
            self.anchor = None

    def estimate(self, now):
        if (self.anchor is not None and self.sample and self.last_sensor is not None
                and 0 <= now - self.sample[0] <= self.TTL
                and 0 <= now - self.last_sensor <= self.SENSOR_TTL):
            return now + self.anchor
        return None

    def timestamp(self, now, wall):
        estimate = self.estimate(now)
        if estimate is not None:
            return estimate
        # Preserve legacy behavior for robots without probe support. Once skew
        # is detected, never send drive commands using a known incorrect clock.
        return None if self.required else wall
