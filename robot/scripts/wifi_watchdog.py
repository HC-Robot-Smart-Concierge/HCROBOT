#!/usr/bin/env python3
"""Lightweight Wi-Fi Internet Watchdog for Raspberry Pi 5 (NetworkManager / nmcli).

Monitors real Internet reachability (not just Wi-Fi link association).
If Internet is unreachable for `fail_threshold * interval` seconds (default: 3 x 15s = 45s),
the watchdog scans nearby Wi-Fi networks and automatically fails over to the highest-priority
saved Wi-Fi profile (`autoconnect=yes`) that is currently in range and has working Internet.

Key safety guarantees:
- Pauses automatically while the Web UI Wi-Fi Manager is performing a manual switch
  (`/tmp/hcrobot_wifi_switch_status.json`).
- Never modifies saved `autoconnect-priority` values.
- Applies a cooldown to failing SSIDs to prevent ping-ponging.
- If no alternative Wi-Fi restores Internet (e.g. ISP outage), restores the original profile.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
from http.client import HTTPConnection, HTTPSConnection, HTTPException
import json
import logging
import os
import re
from pathlib import Path
import signal
import socket
import subprocess
import sys
import time
from typing import Any, Callable, Dict, List, Optional, Tuple
import urllib.request
from urllib.parse import urlsplit

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import wifi_adapter

MANUAL_SWITCH_STATUS_FILE = Path("/tmp/hcrobot_wifi_switch_status.json")
WATCHDOG_STATUS_FILE = Path("/tmp/hcrobot_wifi_watchdog_status.json")

DEFAULT_CHECK_INTERVAL_SEC = 15
DEFAULT_FAIL_THRESHOLD = 3          # 3 x 15s = 45s without Internet
DEFAULT_CONNECT_WAIT_SEC = 20
DEFAULT_VERIFY_DELAY_SEC = 5
DEFAULT_COOLDOWN_SEC = 300          # 5 minutes cooldown per failed SSID
DEFAULT_ALL_FAILED_BACKOFF_SEC = 60
DEFAULT_MANUAL_SWITCH_GRACE_SEC = 120

HTTP_PROBE_URL = "http://connectivitycheck.gstatic.com/generate_204"
TCP_PROBE_TARGETS: Tuple[Tuple[str, int], ...] = (
    ("1.1.1.1", 443),
    ("8.8.8.8", 443),
)

logger = logging.getLogger("hcrobot.wifi_watchdog")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def split_terse(line: str) -> List[str]:
    fields: List[str] = []
    buf: List[str] = []
    escaped = False
    for ch in line:
        if escaped:
            buf.append(ch)
            escaped = False
        elif ch == "\\":
            escaped = True
        elif ch == ":":
            fields.append("".join(buf))
            buf = []
        else:
            buf.append(ch)
    fields.append("".join(buf))
    return fields


def parse_int(val: Any, default: int = 0) -> int:
    try:
        return int(str(val).strip())
    except Exception:
        return default


def run_nmcli(args: List[str], timeout: int = 15) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["nmcli", *args],
        env={**os.environ, "LC_ALL": "C"},
        capture_output=True,
        text=True,
        timeout=timeout,
    )


def has_internet(http_timeout: float = 4.0, tcp_timeout: float = 3.0) -> bool:
    """Return True if real Internet is reachable (detects both dead WAN and captive portals)."""
    try:
        req = urllib.request.Request(
            HTTP_PROBE_URL,
            headers={"User-Agent": "HCRobot-WifiWatchdog/1.0"},
        )
        with urllib.request.urlopen(req, timeout=http_timeout) as resp:
            if resp.status == 204:
                return True
    except Exception:
        pass

    for host, port in TCP_PROBE_TARGETS:
        try:
            with socket.create_connection((host, port), timeout=tcp_timeout):
                return True
        except OSError:
            continue
    return False


def _get_json(connection, path):
    try:
        connection.request("GET", path)
        response = connection.getresponse()
        if response.status == 200:
            data = json.loads(response.read(8192))
            if isinstance(data, dict):
                return data
    except (OSError, HTTPException, ValueError):
        pass
    finally:
        connection.close()
    return {}


def local_status():
    return _get_json(HTTPConnection("127.0.0.1", 8000, timeout=0.8), "/api/v1/system/roaming_ready")


def robot_idle():
    return local_status().get("ready") is True


def backend_online():
    # Only use the operator's configured origin. Captive portal redirects are not a health check.
    origin = os.getenv("HCROBOT_BACKEND_URL", "").strip()
    if not origin:
        return None
    try:
        url = urlsplit(origin)
        if url.scheme not in ("http", "https") or not url.hostname or url.username or url.query or url.fragment:
            return False
        client = HTTPSConnection if url.scheme == "https" else HTTPConnection
        data = _get_json(client(url.hostname, url.port, timeout=1.5), url.path.rstrip("/") + "/health")
        return data.get("status") == "online" and bool(data.get("system"))
    except ValueError:
        return False


def service_checks():
    backend = backend_online()
    local = local_status()
    return {"backend": backend, "pi_mqtt": local.get("mqtt")}


def services_ready(checks):
    # A machine without a configured backend has no backend measurement.
    return checks.get("backend") is not False and checks.get("pi_mqtt") is True


def read_bssid(interface):
    try:
        result = subprocess.run(["iw", "dev", interface, "link"], capture_output=True, text=True,
                                timeout=1, check=True, env={**os.environ, "LC_ALL": "C"})
        match = re.search(r"Connected to ((?:[0-9a-f]{2}:){5}[0-9a-f]{2})\b", result.stdout, re.I)
        return match[1].lower() if match else None
    except (OSError, subprocess.SubprocessError):
        return None


def is_manual_switch_active(
    status_file: Path = MANUAL_SWITCH_STATUS_FILE,
    now_ts: Optional[float] = None,
    grace_sec: int = DEFAULT_MANUAL_SWITCH_GRACE_SEC,
) -> bool:
    """Pause watchdog while Web UI Pi 5 Wi-Fi Manager is actively switching Wi-Fi."""
    if not status_file.is_file():
        return False
    current_ts = time.time() if now_ts is None else now_ts
    try:
        data = json.loads(status_file.read_text(encoding="utf-8"))
    except Exception:
        return False
    if data.get("state") not in ("scheduled", "switching", "rolling_back"):
        return False

    updated_ts: Optional[float] = None
    raw_updated = data.get("updated_at")
    if isinstance(raw_updated, str) and raw_updated.strip():
        try:
            dt = datetime.fromisoformat(raw_updated.replace("Z", "+00:00"))
            updated_ts = dt.timestamp()
        except Exception:
            updated_ts = None
    if updated_ts is None:
        try:
            updated_ts = status_file.stat().st_mtime
        except OSError:
            return False

    return (current_ts - updated_ts) < grace_sec


def write_watchdog_status(
    state: str,
    message: str,
    status_file: Path = WATCHDOG_STATUS_FILE,
    **extra: Any,
) -> None:
    payload = {
        "state": state,
        "message": message,
        "updated_at": now_iso(),
        **extra,
    }
    try:
        status_file.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    except OSError:
        pass


def get_wifi_device_state(nmcli_runner=run_nmcli, interface=None) -> Tuple[Optional[str], str, Optional[str]]:
    """Return (wifi_iface, dev_state, active_connection_name)."""
    proc = nmcli_runner(["-t", "-f", "DEVICE,TYPE,STATE,CONNECTION", "dev", "status"], timeout=8)
    if proc.returncode != 0:
        return None, "unknown", None
    for raw in proc.stdout.splitlines():
        if not raw.strip():
            continue
        parts = split_terse(raw)
        if len(parts) >= 4 and parts[1] == "wifi" and (not interface or parts[0] == interface):
            conn = parts[3].strip()
            return parts[0].strip(), parts[2].strip(), (conn if conn and conn != "--" else None)
    return None, "missing", None


def scan_nearby_ssids(nmcli_runner, interface) -> Dict[str, int]:
    """Return {ssid: best_signal_percent} for Wi-Fi networks currently in range."""
    args = ["-t", "-f", "SSID,SIGNAL", "dev", "wifi", "list", "ifname", interface, "--rescan"]
    proc = nmcli_runner([*args, "yes"], timeout=15)
    if proc.returncode != 0:
        proc = nmcli_runner([*args, "no"], timeout=8)
    if proc.returncode != 0:
        return {}
    nearby: Dict[str, int] = {}
    for raw in proc.stdout.splitlines():
        if not raw.strip():
            continue
        parts = split_terse(raw)
        if len(parts) < 2:
            continue
        ssid = parts[0].strip()
        if not ssid:
            continue
        sig = parse_int(parts[1], 0)
        if ssid not in nearby or sig > nearby[ssid]:
            nearby[ssid] = sig
    return nearby


def list_saved_wifi_profiles(nmcli_runner: Callable[..., Any] = run_nmcli) -> List[Dict[str, Any]]:
    """Return saved 802-11-wireless profiles with ssid, uuid, active, autoconnect, priority."""
    proc = nmcli_runner(["-t", "-f", "NAME,UUID,TYPE,DEVICE", "connection", "show"], timeout=8)
    if proc.returncode != 0:
        return []
    profiles: List[Dict[str, Any]] = []
    for raw in proc.stdout.splitlines():
        if not raw.strip():
            continue
        parts = split_terse(raw)
        if len(parts) < 4 or parts[2] != "802-11-wireless":
            continue
        name, uuid, device = parts[0], parts[1], parts[3]
        det = nmcli_runner(
            [
                "-t",
                "-f",
                "802-11-wireless.ssid,connection.autoconnect,connection.autoconnect-priority",
                "connection",
                "show",
                "uuid",
                uuid,
            ],
            timeout=5,
        )
        ssid = name
        autoconnect = True
        priority = 0
        if det.returncode == 0:
            for dline in det.stdout.splitlines():
                if ":" not in dline:
                    continue
                k, v = dline.split(":", 1)
                k = k.strip()
                v = v.strip()
                if k == "802-11-wireless.ssid" and v:
                    ssid = ":".join(split_terse(v))
                elif k == "connection.autoconnect":
                    autoconnect = v.lower() in ("yes", "true", "1")
                elif k == "connection.autoconnect-priority":
                    priority = parse_int(v, 0)
        profiles.append(
            {
                "name": name,
                "ssid": ssid,
                "uuid": uuid,
                "active": bool(device and device != "--"),
                "device": device,
                "autoconnect": autoconnect,
                "priority": priority,
            }
        )
    return profiles


def select_failover_candidates(
    saved_profiles: List[Dict[str, Any]],
    nearby_ssids: Dict[str, int],
    exclude_ssid: Optional[str],
    cooldowns: Dict[str, float],
    now_ts: float,
) -> List[Dict[str, Any]]:
    """Pick highest-priority in-range saved profiles (`autoconnect=True`), deduplicated by SSID."""
    best_by_ssid: Dict[str, Dict[str, Any]] = {}
    for prof in saved_profiles:
        if not prof.get("autoconnect", True):
            continue
        ssid = prof.get("ssid") or ""
        if not ssid or ssid not in nearby_ssids:
            continue
        if exclude_ssid and ssid == exclude_ssid:
            continue
        if cooldowns.get(ssid, 0.0) > now_ts:
            continue
        enriched = {**prof, "signal": nearby_ssids[ssid]}
        existing = best_by_ssid.get(ssid)
        if existing is None or enriched["priority"] > existing["priority"]:
            best_by_ssid[ssid] = enriched

    candidates = list(best_by_ssid.values())
    candidates.sort(key=lambda x: (-x["priority"], -x["signal"], x["name"].lower()))
    return candidates


class AdapterManager:
    """Run only in the serial watchdog loop. Never interrupt a working link to probe a USB radio."""
    def __init__(self, pin=None):
        self.pin = pin
        self.pending = None
        self.idle_since = None
        self.failed = None
        self.retry_at = 0

    def _report(self, state, interface, changed):
        wifi_adapter.write_json(wifi_adapter.WATCH, dict(ts=time.time(), interface=interface,
                                pin=self.pin, changed_at=changed, state=state))
        return state

    @staticmethod
    def _idle():
        return not is_manual_switch_active() and robot_idle() is True

    @staticmethod
    def _up(uuid, name):
        return run_nmcli(["--wait", "12", "connection", "up", "uuid", uuid,
                          "ifname", name], timeout=15).returncode == 0

    @staticmethod
    def _metric(name, value):
        return run_nmcli(["device", "modify", name, "ipv4.route-metric", str(value)], timeout=6).returncode == 0

    def _switch(self, current, target, mode, changed):
        old, new = current["interface"], target["interface"]
        _, state, _ = get_wifi_device_state(run_nmcli, new)
        if state not in ("connected", "disconnected"):
            return "unmanaged"
        if state == "connected":
            if target["metric"] is None or current["metric"] is None or current["metric"] <= 1:
                return "fallback"
            if mode == "auto":
                from scripts.wifi_roaming import link, WEAK_DBM
                candidate = link(new)
                if not candidate or candidate[2] <= WEAK_DBM:
                    return "fallback"
            # Adjust only the active connection. Leave the saved profiles and the old link intact.
            def apply():
                return self._metric(new, current["metric"] - 1)
            def rollback():
                return self._metric(new, target["metric"])
        else:
            # Only an explicit operator preference may move the current saved profile.
            if mode == "auto" or not self._idle():
                return "fallback"
            active = next((p for p in list_saved_wifi_profiles(run_nmcli) if p["device"] == old), None)
            if not active or not self._idle() or active["ssid"] not in scan_nearby_ssids(run_nmcli, new):
                return "fallback"
            def apply():
                return self._up(active["uuid"], new)
            def rollback():
                return self._up(active["uuid"], old)
        latest, wanted = wifi_adapter.choose(wifi_adapter.inventory(), mode)
        if (latest != current or wanted != target or wifi_adapter.preference() != (mode, changed)
                or not self._idle()):
            return "deferred"
        self._report("switching", old, changed)
        try:
            if apply():
                for delay in (2, 3):
                    time.sleep(delay)
                    if is_manual_switch_active():
                        return "unverified"
                    actual, _ = wifi_adapter.choose(wifi_adapter.inventory(), mode)
                    if (actual and actual["interface"] == new and actual["metric"] is not None
                            and read_bssid(new) and has_internet(http_timeout=1, tcp_timeout=.8)
                            and services_ready(service_checks())):
                        return "active"
        except (OSError, subprocess.SubprocessError):
            logger.warning("Wi-Fi adapter verification failed on %s", new)
        if not self._idle() or wifi_adapter.preference() != (mode, changed):
            return "unverified"
        actual, _ = wifi_adapter.choose(wifi_adapter.inventory(), mode)
        if actual != current or state == "connected":
            if not rollback():
                return "unverified"
            actual, _ = wifi_adapter.choose(wifi_adapter.inventory(), mode)
        if actual and actual["interface"] == old and actual["connected"] and read_bssid(old):
            return "restored"
        return "unverified"

    def tick(self):
        mode, changed = wifi_adapter.preference()
        current, target = wifi_adapter.choose(wifi_adapter.inventory(), mode, self.pin)
        interface = (current or {}).get("interface")
        now = time.monotonic()
        key = (interface, (target or {}).get("interface"), mode, changed)
        if self.pending != key:
            self.pending, self.idle_since = key, None
        if self.pin:
            return self._report("pinned", interface, changed)
        if (not current or not current["connected"] or not target
                or (mode == "auto" and not target["connected"]) or current == target):
            self.idle_since = None
            state = "active" if current and current["connected"] and (mode == "auto" or current == target) else "fallback"
            return self._report(state, interface, changed)
        if self.failed == key and now < self.retry_at:
            return self._report(self.outcome, interface, changed)
        if not self._idle():
            self.idle_since = None
            return self._report("deferred", interface, changed)
        if self.idle_since is None:
            self.idle_since = now
        if now - self.idle_since < 5:
            return self._report("pending", interface, changed)
        self.idle_since = None
        try:
            outcome = self._switch(current, target, mode, changed)
        except (OSError, subprocess.SubprocessError):
            logger.warning("Could not verify Wi-Fi adapter change")
            outcome = "unverified"
        if outcome not in ("active", "deferred"):
            self.failed, self.outcome, self.retry_at = key, outcome, now + 300
        actual, _ = wifi_adapter.choose(wifi_adapter.inventory(), mode)
        return self._report(outcome, (actual or {}).get("interface"), changed)


class WifiWatchdog:
    def __init__(
        self,
        *,
        interval_sec: int = DEFAULT_CHECK_INTERVAL_SEC,
        fail_threshold: int = DEFAULT_FAIL_THRESHOLD,
        connect_wait_sec: int = DEFAULT_CONNECT_WAIT_SEC,
        verify_delay_sec: int = DEFAULT_VERIFY_DELAY_SEC,
        cooldown_sec: int = DEFAULT_COOLDOWN_SEC,
        all_failed_backoff_sec: int = DEFAULT_ALL_FAILED_BACKOFF_SEC,
        internet_checker: Callable[[], bool] = has_internet,
        interface: Optional[str] = None,
        nmcli_runner: Callable[..., Any] = run_nmcli,
        sleep_fn: Callable[[float], None] = time.sleep,
        clock_fn: Callable[[], float] = time.time,
        manual_switch_file: Path = MANUAL_SWITCH_STATUS_FILE,
        status_file: Path = WATCHDOG_STATUS_FILE,
    ) -> None:
        self.interval_sec = max(5, int(interval_sec))
        self.fail_threshold = max(1, int(fail_threshold))
        self.connect_wait_sec = max(5, int(connect_wait_sec))
        self.verify_delay_sec = max(1, int(verify_delay_sec))
        self.cooldown_sec = max(30, int(cooldown_sec))
        self.all_failed_backoff_sec = max(15, int(all_failed_backoff_sec))

        self.internet_checker = internet_checker
        self.pin = self.interface = interface
        self.ap = None
        self.last_checks = {}
        self.deferred = False
        self.nmcli_runner = nmcli_runner
        self.sleep_fn = sleep_fn
        self.clock_fn = clock_fn
        self.manual_switch_file = manual_switch_file
        self.status_file = status_file

        self.consecutive_failures = 0
        self.cooldowns: Dict[str, float] = {}
        self.next_failover_allowed_at: float = 0.0

    def _activate_profile(self, uuid: str, wifi_iface: Optional[str]) -> bool:
        args = ["--wait", str(self.connect_wait_sec), "connection", "up", "uuid", uuid]
        if wifi_iface:
            args.extend(["ifname", wifi_iface])
        try:
            proc = self.nmcli_runner(args, timeout=self.connect_wait_sec + 10)
            return proc.returncode == 0
        except Exception as exc:
            logger.warning("nmcli connection up failed for %s: %s", uuid, exc)
            return False

    def _can_switch(self):
        if (self.interface and self.interface == (self.pin or wifi_adapter.current_interface())
                and not is_manual_switch_active(self.manual_switch_file, now_ts=self.clock_fn()) and robot_idle() is True):
            return True
        self.deferred = True
        write_watchdog_status("deferred", "Chờ robot dừng và kết thúc đổi mạng thủ công.",
                              status_file=self.status_file, **self.last_checks)
        return False

    def _measure(self):
        before = read_bssid(self.interface)
        checks = {"internet": self.internet_checker(), **service_checks()}
        after = read_bssid(self.interface)
        if before != after or self.interface != (self.pin or wifi_adapter.current_interface()):
            return None
        return {"interface": self.interface, "bssid": after, **checks}

    def _verify_after_switch(self, uuid):
        for delay in (self.verify_delay_sec, 2):
            self.sleep_fn(delay)
            if is_manual_switch_active(self.manual_switch_file, now_ts=self.clock_fn()):
                return None
            checks = self._measure()
            if checks:
                self.last_checks = checks
                if (checks["bssid"] and checks["internet"] and services_ready(checks)
                        and any(p["active"] and p["uuid"] == uuid and p["device"] == self.interface
                                for p in list_saved_wifi_profiles(self.nmcli_runner))
                        and read_bssid(self.interface) == checks["bssid"]):
                    return checks
        return None

    def attempt_failover(self) -> bool:
        self.deferred = False
        now_ts = self.clock_fn()
        wifi_iface, dev_state, active_conn = get_wifi_device_state(self.nmcli_runner, self.interface)
        if not wifi_iface or dev_state not in ("connected", "disconnected"):
            return False
        saved_profiles = [p for p in list_saved_wifi_profiles(self.nmcli_runner)
                          if not p["active"] or p["device"] == wifi_iface]
        if not self._can_switch():
            return False
        nearby_ssids = scan_nearby_ssids(self.nmcli_runner, wifi_iface)

        active_profile = next((p for p in saved_profiles if p["active"]), None)
        if active_profile is None and active_conn:
            active_profile = next((p for p in saved_profiles if p["name"] == active_conn), None)

        orig_ssid = active_profile["ssid"] if active_profile else None
        orig_uuid = active_profile["uuid"] if active_profile else None

        # When disconnected, include even the highest-priority saved profile (do not exclude anything).
        exclude_ssid = orig_ssid if dev_state == "connected" else None
        candidates = select_failover_candidates(
            saved_profiles=saved_profiles,
            nearby_ssids=nearby_ssids,
            exclude_ssid=exclude_ssid,
            cooldowns=self.cooldowns,
            now_ts=now_ts,
        )

        # If every candidate was in cooldown, retry non-current in-range candidates anyway.
        if not candidates and self.cooldowns:
            candidates = select_failover_candidates(
                saved_profiles=saved_profiles,
                nearby_ssids=nearby_ssids,
                exclude_ssid=exclude_ssid,
                cooldowns={},
                now_ts=now_ts,
            )

        if not candidates:
            logger.warning(
                "No alternative saved in-range Wi-Fi found (device=%s, state=%s, current=%s, nearby=%d).",
                wifi_iface,
                dev_state,
                orig_ssid,
                len(nearby_ssids),
            )
            self.next_failover_allowed_at = now_ts + self.all_failed_backoff_sec
            write_watchdog_status(
                "no_alternative",
                "Không có Wi-Fi đã lưu nào khác trong vùng phủ sóng.",
                status_file=self.status_file,
                active_ssid=orig_ssid,
                nearby_count=len(nearby_ssids),
                **self.last_checks,
            )
            return False

        logger.warning(
            "Internet lost for %ds on '%s' (state=%s). Trying %d saved Wi-Fi candidate(s)...",
            self.consecutive_failures * self.interval_sec,
            orig_ssid or "none",
            dev_state,
            len(candidates),
        )

        moved_away = False
        for cand in candidates:
            logger.info(
                "Trying failover to '%s' (SSID='%s', priority=%d, signal=%d%%)...",
                cand["name"],
                cand["ssid"],
                cand["priority"],
                cand["signal"],
            )
            write_watchdog_status(
                "switching",
                f"Đang thử chuyển sang Wi-Fi {cand['ssid']}...",
                status_file=self.status_file,
                from_ssid=orig_ssid,
                to_ssid=cand["ssid"],
                interface=self.interface,
                bssid=read_bssid(self.interface),
            )

            if not self._can_switch():
                return False
            connected = self._activate_profile(cand["uuid"], wifi_iface)
            moved_away = True
            checks = self._verify_after_switch(cand["uuid"]) if connected else None
            if checks:
                if orig_ssid:
                    self.cooldowns[orig_ssid] = self.clock_fn() + self.cooldown_sec
                self.consecutive_failures = 0
                logger.info(
                    "Failover succeeded: switched from '%s' to '%s' (Internet restored).",
                    orig_ssid or "none",
                    cand["ssid"],
                )
                write_watchdog_status(
                    "switched",
                    f"Đã tự chuyển Wi-Fi từ {orig_ssid or 'mất kết nối'} sang {cand['ssid']}.",
                    status_file=self.status_file,
                    from_ssid=orig_ssid,
                    to_ssid=cand["ssid"],
                    **checks,
                )
                return True

            logger.warning("Candidate '%s' failed connectivity checks; cooling down for %ds.", cand["ssid"], self.cooldown_sec)
            self.cooldowns[cand["ssid"]] = self.clock_fn() + self.cooldown_sec

        # A positive WAN probe alone does not establish that the robot can communicate.
        if moved_away and orig_uuid and orig_ssid and orig_ssid in nearby_ssids:
            if not self._can_switch():
                return False
            logger.warning("Restoring original profile '%s'.", orig_ssid)
            self._activate_profile(orig_uuid, wifi_iface)

        self.next_failover_allowed_at = self.clock_fn() + self.all_failed_backoff_sec
        write_watchdog_status(
            "all_failed",
            "Chưa xác minh được kết nối trên mạng dự phòng. Sẽ thử lại sau.",
            status_file=self.status_file,
            active_ssid=orig_ssid,
        )
        return False

    def tick(self) -> str:
        """Execute one watchdog check cycle. Returns status string."""
        interface = self.pin or wifi_adapter.current_interface()
        if interface != self.interface:
            self.interface, self.ap = interface, None
            self.last_checks, self.cooldowns = {}, {}
            self.consecutive_failures = self.next_failover_allowed_at = 0
        if not self.interface:
            return "no_adapter"
        now_ts = self.clock_fn()
        if is_manual_switch_active(self.manual_switch_file, now_ts=now_ts):
            self.consecutive_failures = 0
            return "paused_manual_switch"

        checks = self._measure()
        if checks is None:
            self.consecutive_failures = 0
            self.last_checks = {}
            return "ap_changed"
        self.last_checks = checks
        if self.ap != checks["bssid"]:
            self.ap = checks["bssid"]
            self.consecutive_failures = 0
        if checks["internet"]:
            if self.consecutive_failures > 0:
                logger.info("Internet recovered after %d failed check(s).", self.consecutive_failures)
            self.consecutive_failures = 0
            _, _, active_conn = get_wifi_device_state(self.nmcli_runner, self.interface)
            state = "online" if services_ready(checks) else "service_degraded"
            write_watchdog_status(
                state,
                "Có Internet." if state == "online" else "Có Internet, cần kiểm tra backend hoặc MQTT.",
                status_file=self.status_file,
                active_connection=active_conn,
                **checks,
            )
            # A backend outage alone is not a reason to cycle saved networks.
            return state

        self.consecutive_failures += 1
        logger.warning(
            "Internet check failed (%d/%d).",
            self.consecutive_failures,
            self.fail_threshold,
        )
        write_watchdog_status(
            "degraded",
            f"Mất Internet ({self.consecutive_failures}/{self.fail_threshold}).",
            status_file=self.status_file,
            consecutive_failures=self.consecutive_failures,
            fail_threshold=self.fail_threshold,
            **checks,
        )

        if self.consecutive_failures < self.fail_threshold:
            return "degraded"

        if now_ts < self.next_failover_allowed_at:
            return "backoff"

        switched = self.attempt_failover()
        if self.deferred:
            return "deferred"
        return "switched" if switched else "failover_failed"


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="HC-Robot Pi 5 Wi-Fi Internet Watchdog")
    parser.add_argument("--interval", type=int, default=DEFAULT_CHECK_INTERVAL_SEC, help="Seconds between checks (default: 15)")
    parser.add_argument("--fail-threshold", type=int, default=DEFAULT_FAIL_THRESHOLD, help="Consecutive failures before failover (default: 3 -> 45s)")
    parser.add_argument("--connect-wait", type=int, default=DEFAULT_CONNECT_WAIT_SEC, help="Seconds to wait for nmcli up (default: 20)")
    parser.add_argument("--verify-delay", type=int, default=DEFAULT_VERIFY_DELAY_SEC, help="Seconds after connect before Internet check (default: 5)")
    parser.add_argument("--cooldown", type=int, default=DEFAULT_COOLDOWN_SEC, help="Cooldown seconds for failed SSIDs (default: 300)")
    parser.add_argument("--backoff", type=int, default=DEFAULT_ALL_FAILED_BACKOFF_SEC, help="Backoff seconds if all Wi-Fi fail (default: 60)")
    parser.add_argument("--once", action="store_true", help="Run one check cycle and exit")
    parser.add_argument("--smart-roaming", action="store_true", help="Enable guarded same-SSID AP switching")
    parser.add_argument("--link-monitor", action="store_true", help="Adapt video and admin traffic to Wi-Fi quality")
    parser.add_argument("--interface", help="Pin an interface instead of automatic selection and Admin preferences")
    args = parser.parse_args(argv)

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        stream=sys.stdout,
    )

    stop_requested = False

    def _handle_stop(signum, _frame):
        nonlocal stop_requested
        logger.info("Received signal %s; stopping Wi-Fi watchdog.", signum)
        stop_requested = True

    signal.signal(signal.SIGTERM, _handle_stop)
    signal.signal(signal.SIGINT, _handle_stop)

    watchdog = WifiWatchdog(
        interface=args.interface,
        interval_sec=args.interval,
        fail_threshold=args.fail_threshold,
        connect_wait_sec=args.connect_wait,
        verify_delay_sec=args.verify_delay,
        cooldown_sec=args.cooldown,
        all_failed_backoff_sec=args.backoff,
    )

    logger.info(
        "Wi-Fi Watchdog started (interval=%ds, fail_threshold=%d => ~%ds, cooldown=%ds).",
        watchdog.interval_sec,
        watchdog.fail_threshold,
        watchdog.interval_sec * watchdog.fail_threshold,
        watchdog.cooldown_sec,
    )

    if args.once:
        result = watchdog.tick()
        logger.info("Single check result: %s", result)
        return 0

    monitor = None
    if args.smart_roaming or args.link_monitor:
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        from scripts.wifi_roaming import RoamingMonitor
        monitor = RoamingMonitor(args.smart_roaming, args.interface)
    manager = AdapterManager(args.interface)
    next_check = next_sample = next_adapter = 0
    while not stop_requested:
        if time.monotonic() >= next_adapter:
            try:
                manager.tick()
            except (OSError, subprocess.SubprocessError, ValueError) as exc:
                logger.warning("Cannot select Wi-Fi adapter: %s", exc)
            next_adapter = time.monotonic() + 3
        # Serialize profile failover and roaming. Sampling must not increment the WAN failure count.
        if time.monotonic() >= next_check:
            try:
                watchdog.tick()
            except Exception as exc:
                logger.exception("Unexpected error in watchdog tick: %s", exc)
            next_check = time.monotonic() + watchdog.interval_sec
        if monitor and not stop_requested and time.monotonic() >= next_sample:
            next_sample = time.monotonic() + 2
            try:
                monitor.tick()
            except Exception as exc:
                logger.warning("Link sample unavailable: %s", exc)
                monitor.weak_since = monitor.idle_since = None
                next_sample = time.monotonic() + 5
        time.sleep(1)

    logger.info("Wi-Fi Watchdog stopped cleanly.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
