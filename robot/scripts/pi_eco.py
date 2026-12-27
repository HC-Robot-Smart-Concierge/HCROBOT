"""Local Pi resource policy. No polling, subprocess or file I/O in motion callbacks."""
import json
import logging
import os
from pathlib import Path
from queue import Empty, Full, Queue
import time

from scripts.pi_power_monitor import LOW_VOLTAGE_V

logger = logging.getLogger(__name__)
MODES = ("auto", "eco", "normal")
SAMPLE_SEC = 2
RECOVER_SEC = 30
# Enter after two consecutive high samples. Keep the lower exit boundary
# until the Pi has had time to cool down / reclaim memory.
LIMITS = {"cpu_pct": (85, 70), "ram_pct": (85, 78), "temp_c": (75, 70),
          "swap_pages_sec": (256, 64)}


class ProcUsage:
    """Read Linux counters, excluding reclaimable RAM and inactive swap usage."""
    def __init__(self, root=Path("/proc")):
        self.root = root
        self.cpu = self.pages = None

    def sample(self, now):
        metrics = {}
        try:
            with (self.root / "stat").open() as src:
                ticks = list(map(int, src.readline().split()[1:9]))
            total, idle = sum(ticks), ticks[3] + ticks[4]
            if self.cpu and total > self.cpu[0]:
                busy = 1 - (idle - self.cpu[1]) / (total - self.cpu[0])
                metrics["cpu_pct"] = round(100 * max(0, min(1, busy)), 1)
            self.cpu = total, idle
        except (OSError, ValueError, IndexError):
            self.cpu = None
        try:
            mem = {k.rstrip(":"): int(value) for k, value, *_ in
                   (line.split() for line in (self.root / "meminfo").read_text().splitlines())}
            metrics["ram_pct"] = round(100 * (1 - mem["MemAvailable"] / mem["MemTotal"]), 1)
            metrics["swap_mb"] = round((mem["SwapTotal"] - mem["SwapFree"]) / 1024)
        except (OSError, ValueError, KeyError, ZeroDivisionError):
            pass
        try:
            vm = dict(line.split() for line in (self.root / "vmstat").read_text().splitlines())
            count = int(vm["pswpin"]) + int(vm["pswpout"])
            if self.pages and now > self.pages[0] and count >= self.pages[1]:
                metrics["swap_pages_sec"] = round((count - self.pages[1]) / (now - self.pages[0]))
            self.pages = now, count
        except (OSError, ValueError, KeyError):
            self.pages = None
        return metrics


class EcoController:
    def __init__(self, path=Path("/var/lib/hcrobot/eco.json")):
        self.path = path
        self.commands = Queue(maxsize=4)
        self.mode, self._last_ts = "auto", 0
        self._previous = set()
        self._reasons = set()
        self._clear_since = None
        self._sample = {}
        self._pressure = set()
        self._forced = []
        self._status = {}
        self._usage = ProcUsage()

    @property
    def active(self):
        return self._status.get("active", False)

    @property
    def undervoltage_now(self):
        return "undervoltage" in self._status.get("reasons", ())

    def status(self):
        return dict(self._status)

    def load(self):
        try:
            saved = json.loads(self.path.read_text())
            if saved["mode"] in MODES and 0 < saved["ts"] <= time.time() + 2:
                self.mode, self._last_ts = saved["mode"], saved["ts"]
        except FileNotFoundError:
            pass
        except (OSError, ValueError, TypeError, KeyError):
            logger.warning("Cannot read Eco preference, using automatic mode")

    def update(self, now, power, metrics, weak=False):
        voltage = power.get("ext5v_v")
        self._sample = {**metrics, "temp_c": power.get("cpu_temp_c"), "voltage_v": voltage,
                        "sampled_at": time.time()}
        flags = power.get("flags") or {}
        self._forced = []
        if flags.get("under_voltage_now") or power.get("hwmon_undervoltage"):
            self._forced.append("undervoltage")
        if flags.get("throttled_now") or flags.get("soft_temp_limit_now") or flags.get("freq_capped_now"):
            self._forced.append("throttled")
        high, hold = set(), set()
        for key, (enter, leave) in LIMITS.items():
            value = self._sample.get(key)
            if value is not None and value >= enter:
                high.add(key)
            if value is not None and value > leave:
                hold.add(key)
        if voltage is not None and 0 < voltage < LOW_VOLTAGE_V:
            high.add("voltage_v")
        if voltage is not None and 0 < voltage < 4.90:
            hold.add("voltage_v")
        if weak:
            high.add("wifi")
            hold.add("wifi")
        self._pressure = high | set(self._forced)
        self._reasons.update(self._forced)
        self._reasons.update(high & self._previous)
        self._previous = high
        # Missing readings are not evidence that the overloaded resource recovered.
        missing = any(self._sample.get(k) is None for k in self._reasons if k in LIMITS or k == "voltage_v")
        if self._reasons and not (hold or self._forced or missing):
            if self._clear_since is None:
                self._clear_since = now
            if now - self._clear_since >= RECOVER_SEC:
                self._reasons.clear()
        else:
            self._clear_since = None
        self._refresh()

    def _refresh(self):
        automatic = self.mode == "auto" and bool(self._reasons)
        self._status = {**self._sample, "mode": self.mode, "changed_at": self._last_ts,
                        "active": self.mode == "eco" or automatic or bool(self._forced),
                        "forced": bool(self._forced), "reasons": sorted(self._pressure),
                        "recovering": automatic and not self._pressure}

    def submit(self, message, reply):
        try:
            self.commands.put_nowait((message, reply))
        except Full:
            reply(False, "eco_busy")

    def _apply(self, message):
        body, stamp = message.get("payload"), message.get("ts")
        mode = body.get("mode") if isinstance(body, dict) else None
        if mode not in MODES:
            return False, "invalid_eco_mode"
        if (type(stamp) not in (float, int) or not -1 <= time.time() - stamp <= 5
                or stamp < self._last_ts or (stamp == self._last_ts and mode != self.mode)):
            return False, "stale_eco_mode"
        if stamp != self._last_ts:
            try:
                self.path.parent.mkdir(parents=True, exist_ok=True)
                tmp = self.path.with_suffix(".tmp")
                tmp.write_text(json.dumps({"mode": mode, "ts": stamp}))
                os.replace(tmp, self.path)
            except OSError:
                return False, "eco_save_failed"
            self.mode, self._last_ts = mode, stamp
            self._refresh()
        return True, "eco_mode:" + mode

    def watch(self, stop, power, weak):
        self.load()
        deadline = 0
        while not stop.is_set():
            now = time.monotonic()
            if now >= deadline:
                try:
                    self.update(now, power(), self._usage.sample(now), weak())
                except Exception:
                    logger.exception("Pi resource sampling failed")
                deadline = time.monotonic() + SAMPLE_SEC
            try:
                message, reply = self.commands.get(timeout=max(0, deadline - time.monotonic()))
            except Empty:
                continue
            if not stop.is_set():
                reply(*self._apply(message))
