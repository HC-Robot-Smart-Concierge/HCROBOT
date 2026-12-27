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
import json
import logging
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import time
from typing import Any, Callable, Dict, List, Optional, Tuple
import urllib.request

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
    if data.get("state") != "switching":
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


def get_wifi_device_state(nmcli_runner: Callable[..., Any] = run_nmcli) -> Tuple[Optional[str], str, Optional[str]]:
    """Return (wifi_iface, dev_state, active_connection_name)."""
    proc = nmcli_runner(["-t", "-f", "DEVICE,TYPE,STATE,CONNECTION", "dev", "status"], timeout=8)
    if proc.returncode != 0:
        return None, "unknown", None
    for raw in proc.stdout.splitlines():
        if not raw.strip():
            continue
        parts = split_terse(raw)
        if len(parts) >= 4 and parts[1] == "wifi":
            conn = parts[3].strip()
            return parts[0].strip(), parts[2].strip(), (conn if conn and conn != "--" else None)
    return None, "missing", None


def scan_nearby_ssids(nmcli_runner: Callable[..., Any] = run_nmcli) -> Dict[str, int]:
    """Return {ssid: best_signal_percent} for Wi-Fi networks currently in range."""
    proc = nmcli_runner(["-t", "-f", "SSID,SIGNAL", "dev", "wifi", "list", "--rescan", "yes"], timeout=15)
    if proc.returncode != 0:
        proc = nmcli_runner(["-t", "-f", "SSID,SIGNAL", "dev", "wifi", "list", "--rescan", "no"], timeout=8)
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
                    ssid = v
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

    def _verify_internet_after_switch(self) -> bool:
        self.sleep_fn(self.verify_delay_sec)
        if self.internet_checker():
            return True
        self.sleep_fn(2)
        return self.internet_checker()

    def attempt_failover(self) -> bool:
        now_ts = self.clock_fn()
        wifi_iface, dev_state, active_conn = get_wifi_device_state(self.nmcli_runner)
        saved_profiles = list_saved_wifi_profiles(self.nmcli_runner)
        nearby_ssids = scan_nearby_ssids(self.nmcli_runner)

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
            if is_manual_switch_active(self.manual_switch_file, now_ts=self.clock_fn()):
                logger.info("Manual Wi-Fi switch detected during failover; aborting watchdog failover.")
                return False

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
            )

            connected = self._activate_profile(cand["uuid"], wifi_iface)
            moved_away = True
            if connected and self._verify_internet_after_switch():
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
                )
                return True

            logger.warning("Candidate '%s' did not restore Internet; cooling down for %ds.", cand["ssid"], self.cooldown_sec)
            self.cooldowns[cand["ssid"]] = self.clock_fn() + self.cooldown_sec

        # None of the alternatives had Internet — restore original profile so Pi 5 stays on primary network.
        if moved_away and orig_uuid and orig_ssid and orig_ssid in nearby_ssids:
            logger.warning("All failover candidates lacked Internet; restoring original profile '%s'.", orig_ssid)
            self._activate_profile(orig_uuid, wifi_iface)

        self.next_failover_allowed_at = self.clock_fn() + self.all_failed_backoff_sec
        write_watchdog_status(
            "all_failed",
            "Các Wi-Fi đã lưu gần đây đều không có Internet; sẽ thử lại sau.",
            status_file=self.status_file,
            active_ssid=orig_ssid,
        )
        return False

    def tick(self) -> str:
        """Execute one watchdog check cycle. Returns status string."""
        now_ts = self.clock_fn()
        if is_manual_switch_active(self.manual_switch_file, now_ts=now_ts):
            self.consecutive_failures = 0
            return "paused_manual_switch"

        if self.internet_checker():
            if self.consecutive_failures > 0:
                logger.info("Internet recovered after %d failed check(s).", self.consecutive_failures)
            self.consecutive_failures = 0
            wifi_iface, _, active_conn = get_wifi_device_state(self.nmcli_runner)
            write_watchdog_status(
                "online",
                "Kết nối Internet bình thường.",
                status_file=self.status_file,
                interface=wifi_iface,
                active_connection=active_conn,
            )
            return "online"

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
        )

        if self.consecutive_failures < self.fail_threshold:
            return "degraded"

        if now_ts < self.next_failover_allowed_at:
            return "backoff"

        switched = self.attempt_failover()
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
    parser.add_argument("--interface", default="wlan0", help="Wi-Fi interface for link monitoring and roaming")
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
    next_check = next_sample = 0
    while not stop_requested:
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
