"""Read-only connectivity measurements and optional local watchdog telemetry."""
from collections import deque
from datetime import datetime
from ipaddress import IPv4Address
import json
import os
import re
import subprocess
from threading import Lock
from pathlib import Path
import time

from scripts.wifi_watchdog import MANUAL_SWITCH_STATUS_FILE, WATCHDOG_STATUS_FILE, has_internet
from scripts.wifi_adapter import watch_status

LINK_STATUS = Path("/run/hcrobot-wifi-link.json")


def local_link_status(path=LINK_STATUS):
    try:
        with path.open("rb") as stream:
            sample = json.loads(stream.read(2048))
        # Normally sampled every two seconds. A blocked watchdog cannot keep
        # throttling a new link for the duration of a failover attempt.
        if 0 <= time.time() - sample["ts"] <= (15 if sample.get("roaming") == "switching" else 6):
            return sample
    except (OSError, TypeError, KeyError, ValueError):
        pass
    return {}


class BandwidthLimit:
    """Share a cached signal across stream consumers, outside the control path."""
    def __init__(self):
        self.next_read = 0
        self.limited = False

    def __call__(self):
        now = time.monotonic()
        if now >= self.next_read:
            self.next_read = now + 1
            link = local_link_status()
            watch = watch_status()
            self.limited = (link.get("limited") is True
                            and (not watch or link.get("interface") == watch.get("interface")))
        return self.limited


def recent_sample(path, now, max_age):
    try:
        with path.open("rb") as stream:
            sample = json.loads(stream.read(4096))
        stamp = datetime.fromisoformat(sample["updated_at"].replace("Z", "+00:00")).timestamp()
        if 0 <= now - stamp <= max_age:
            return sample
    except (OSError, TypeError, ValueError, KeyError, AttributeError, OverflowError):
        pass
    return {}


def same_ap(sample, bssid, interface):
    return (bool(bssid) and sample.get("interface") == interface
            and str(sample.get("bssid") or "").lower() == bssid)


def gateway_sample(interface):
    """One Wi-Fi gateway echo. Missing tools, routes and permission errors are unknown."""
    try:
        route = subprocess.run(
            ["ip", "-4", "route", "show", "default", "dev", interface],
            capture_output=True, text=True, timeout=0.6, check=True,
        )
        match = re.search(r"^default via ([0-9.]+)\s", route.stdout, re.MULTILINE)
        if not match:
            return None, None, None
        gateway = str(IPv4Address(match.group(1)))
        result = subprocess.run(
            ["ping", "-n", "-I", interface, "-c", "1", "-W", "1", gateway],
            capture_output=True, text=True, timeout=1.6, check=False, env={**os.environ, "LC_ALL": "C"},
        )
        delay = re.search(r"time=([0-9.]+) ms", result.stdout) if result.returncode == 0 else None
        return gateway, {0: True, 1: False}.get(result.returncode), float(delay[1]) if delay else None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None, None, None


class NetworkStatus:
    def __init__(self):
        self._lock = Lock()
        self._sample = None
        self._at = None
        self._network = None
        self._internet_at = None
        self._internet = None
        self._replies = deque(maxlen=12)
        self._answered = False

    def snapshot(self, read_wifi):
        # Run in FastAPI's sync worker pool, never in the LiDAR or motion loops.
        with self._lock:
            now = time.monotonic()
            wifi = read_wifi()
            interface = wifi.get("interface")
            bssid = (wifi.get("bssid") or "").lower() if wifi.get("connected") else None
            if (self._at is not None and now - self._at < 4 and bssid
                    and self._network[:3] == (interface, wifi.get("ssid"), bssid)):
                return self._sample
            gateway, reply, rtt = gateway_sample(interface) if interface and wifi.get("connected") else (None, None, None)
            network = (interface, wifi.get("ssid"), bssid, gateway)
            if not bssid or self._network != network or self._at is None or now - self._at > 20:
                self._replies.clear()
                self._answered = False
                self._internet_at = None
                self._network = network
            if reply is not None:
                self._replies.append(reply)
                self._answered |= reply
            else:
                self._replies.clear()
                self._answered = False
            loss = None
            # Some campus gateways block ICMP. Do not report 100% loss without a baseline.
            if len(self._replies) >= 3 and self._answered:
                loss = round(100 * self._replies.count(False) / len(self._replies), 1)

            wall = time.time()
            watchdog = recent_sample(WATCHDOG_STATUS_FILE, wall, 35)
            link = local_link_status()
            if not same_ap(link, bssid, interface):
                link = {}
            if not same_ap(watchdog, bssid, interface):
                watchdog = {}
            switching = ((wifi.get("adapter") or {}).get("state") == "switching"
                         or watchdog.get("state") == "switching"
                         or recent_sample(MANUAL_SWITCH_STATUS_FILE, wall, 60).get("state") == "switching"
                         or link.get("roaming") == "switching")
            # Reuse the watchdog's check. Standalone monitoring never starts failover.
            if not bssid or switching:
                self._internet = self._internet_at = None
            elif isinstance(watchdog.get("internet"), bool):
                self._internet = watchdog["internet"]
                self._internet_at = None
            elif self._internet_at is None or now - self._internet_at >= 20:
                self._internet = has_internet(http_timeout=1, tcp_timeout=0.6)
                self._internet_at = now

            self._sample = {
                "interface": interface, "band": wifi.get("band"),
                "ssid": wifi.get("ssid"), "bssid": bssid,
                "signal_dbm": wifi.get("signal_dbm"), "signal_percent": wifi.get("signal_percent"),
                "backend": None if switching else watchdog.get("backend"),
                "pi_mqtt": None if switching else watchdog.get("pi_mqtt"),
                "internet": None if switching else self._internet,
                "switching": switching, "packet_loss_percent": loss,
                "gateway_samples": len(self._replies), "gateway_rtt_ms": rtt,
                "limited": link.get("limited"), "smart_roaming": link.get("smart_roaming"),
                "roaming": link.get("roaming"), "last_roam": link.get("last_roam"),
            }
            self._at = now
            return self._sample
