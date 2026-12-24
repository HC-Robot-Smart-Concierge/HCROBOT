"""Raspberry Pi 5 hardware identity probe (MAC/serial/online) and SSH shell helpers."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
import re
import socket
import time
from typing import Any, Dict, Optional, Tuple

import paramiko

from app.core.config import settings

MAC_PATTERN = re.compile(r"^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$")
DEFAULT_KEY_FILENAME = "hc_robot_pi5_ed25519"

PROBE_REMOTE_CMD = (
    "echo ===HOST===; hostname 2>/dev/null; "
    "echo ===IPS===; hostname -I 2>/dev/null; "
    "echo ===SERIAL===; awk '/Serial/ {print $3}' /proc/cpuinfo 2>/dev/null; "
    "echo ===MACS===; "
    "for d in /sys/class/net/*; do "
    "n=$(basename \"$d\"); "
    "[ \"$n\" != \"lo\" ] && [ -r \"$d/address\" ] && echo \"$n=$(cat \"$d/address\")\"; "
    "done; "
    "echo ===POWERSAVE===; "
    "test -f /etc/NetworkManager/conf.d/wifi-powersave-off.conf && echo configured || echo default"
)


def normalize_mac(raw: Optional[str]) -> Optional[str]:
    """Validate and normalize MAC address to uppercase colon-separated form."""
    if raw is None:
        return None
    cleaned = raw.strip().replace("-", ":").upper()
    if not cleaned:
        return None
    if not MAC_PATTERN.match(cleaned):
        raise ValueError("Dia chi MAC khong hop le (dinh dang chuan: AA:BB:CC:DD:EE:FF).")
    return cleaned


def resolve_ssh_key_path(explicit_path: Optional[str] = None) -> Optional[str]:
    """Resolve an existing SSH private key path from settings or default ~/.ssh."""
    candidates = []
    if explicit_path:
        candidates.append(Path(explicit_path).expanduser())
    if settings.PI5_SSH_KEY_PATH:
        candidates.append(Path(settings.PI5_SSH_KEY_PATH).expanduser())
    candidates.append(Path.home() / ".ssh" / DEFAULT_KEY_FILENAME)
    for path in candidates:
        if path.is_file():
            return str(path)
    return None


def tcp_probe(host: str, port: int, timeout: float = 3.0) -> Tuple[bool, Optional[int]]:
    """Measure TCP reachability and RTT latency in milliseconds."""
    start = time.perf_counter()
    try:
        with socket.create_connection((host, int(port)), timeout=timeout):
            latency_ms = int(round((time.perf_counter() - start) * 1000))
            return True, latency_ms
    except OSError:
        return False, None


def _select_primary_mac(macs: Dict[str, str]) -> Optional[str]:
    """Pick the most stable hardware MAC: eth0 > wlan0 > USB Wi-Fi > any other."""
    for preferred in ("eth0", "end0", "wlan0"):
        if preferred in macs:
            return macs[preferred]
    for iface, addr in macs.items():
        if iface.startswith("wl") or iface.startswith("en"):
            return addr
    return next(iter(macs.values()), None)


def parse_probe_output(stdout: str) -> Dict[str, Any]:
    """Parse structured hardware output returned by PROBE_REMOTE_CMD."""
    section = ""
    hostname: Optional[str] = None
    serial: Optional[str] = None
    ips: list[str] = []
    macs: Dict[str, str] = {}
    powersave = "unknown"

    for raw_line in (stdout or "").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("===") and line.endswith("==="):
            section = line.strip("=")
            continue
        if section == "HOST" and not hostname:
            hostname = line
        elif section == "IPS":
            ips.extend(tok for tok in line.split() if tok)
        elif section == "SERIAL" and not serial:
            serial = line
        elif section == "MACS" and "=" in line:
            iface, raw_mac = line.split("=", 1)
            try:
                norm = normalize_mac(raw_mac)
            except ValueError:
                norm = None
            if norm and norm != "00:00:00:00:00:00":
                macs[iface.strip()] = norm
        elif section == "POWERSAVE":
            powersave = line

    return {
        "hostname": hostname,
        "serial_number": serial,
        "ips": ips,
        "macs": macs,
        "primary_mac": _select_primary_mac(macs),
        "wifi_powersave_status": powersave,
    }


def create_ssh_client(
    host: str,
    port: int = 22,
    username: Optional[str] = None,
    password: Optional[str] = None,
    key_path: Optional[str] = None,
    timeout: float = 6.0,
) -> paramiko.SSHClient:
    """Open an authenticated Paramiko SSH client using key first, then env password."""
    client = paramiko.SSHClient()
    user = (username or settings.PI5_SSH_USER or "phuc").strip()
    resolved_key = resolve_ssh_key_path(key_path)
    use_saved_password = (
        password is None
        and bool(settings.PI5_SSH_PASSWORD)
        and host == settings.PI5_SSH_HOST
        and int(port) == settings.PI5_SSH_PORT
        and user == settings.PI5_SSH_USER
    )
    pwd = settings.PI5_SSH_PASSWORD if use_saved_password else password
    if use_saved_password:
        client.load_system_host_keys()
    else:
        client.set_missing_host_key_policy(paramiko.AutoAddPolicy())

    connect_kwargs: Dict[str, Any] = {
        "hostname": host,
        "port": int(port),
        "username": user,
        "timeout": timeout,
        "banner_timeout": timeout,
        "auth_timeout": timeout,
        "allow_agent": True,
        "look_for_keys": True,
    }
    if resolved_key:
        connect_kwargs["key_filename"] = resolved_key
    if pwd:
        connect_kwargs["password"] = pwd

    try:
        client.connect(**connect_kwargs)
        transport = client.get_transport()
        if transport is not None:
            transport.set_keepalive(10)
        return client
    except Exception:
        client.close()
        raise


def probe_pi5_connection(
    host: str,
    *,
    port: Optional[int] = None,
    username: Optional[str] = None,
    expected_mac: Optional[str] = None,
    timeout: float = 5.0,
) -> Dict[str, Any]:
    """Check real Pi 5 reachability and read hardware MAC/serial over SSH."""
    target_host = (host or settings.PI5_SSH_HOST).strip()
    target_port = int(port or settings.PI5_SSH_PORT)
    checked_at = datetime.now(timezone.utc).isoformat()
    norm_expected = normalize_mac(expected_mac) if expected_mac else None

    ssh_ok, ssh_ms = tcp_probe(target_host, target_port, timeout=min(timeout, 3.0))
    api_ok, api_ms = tcp_probe(target_host, 8000, timeout=min(timeout, 2.5))
    latency_ms = ssh_ms if ssh_ms is not None else api_ms

    result: Dict[str, Any] = {
        "online": bool(ssh_ok or api_ok),
        "verified": False,
        "mac_matched": None,
        "expected_mac": norm_expected,
        "detected_mac": None,
        "macs": {},
        "hostname": None,
        "serial_number": None,
        "ips": [],
        "wifi_powersave_status": "unknown",
        "host": target_host,
        "port": target_port,
        "ssh_reachable": ssh_ok,
        "api_reachable": api_ok,
        "latency_ms": latency_ms,
        "checked_at": checked_at,
        "auth_error": None,
        "message": "",
    }

    if not ssh_ok and not api_ok:
        result["message"] = f"Khong the ket noi toi Pi 5 tai {target_host} (Offline)."
        return result

    if not ssh_ok:
        result["message"] = f"Pi 5 API :8000 dang mo ({api_ms} ms) nhung cong SSH :{target_port} khong phan hoi."
        return result

    client: Optional[paramiko.SSHClient] = None
    try:
        client = create_ssh_client(target_host, port=target_port, username=username, timeout=timeout)
        _, stdout, _ = client.exec_command(PROBE_REMOTE_CMD, timeout=timeout)
        parsed = parse_probe_output(stdout.read().decode("utf-8", errors="replace"))
        result.update({
            "detected_mac": parsed["primary_mac"],
            "macs": parsed["macs"],
            "hostname": parsed["hostname"],
            "serial_number": parsed["serial_number"],
            "ips": parsed["ips"],
            "wifi_powersave_status": parsed["wifi_powersave_status"],
        })
        all_macs = set(parsed["macs"].values())
        if norm_expected:
            matched = norm_expected in all_macs
            result["mac_matched"] = matched
            result["verified"] = matched
            result["message"] = (
                f"Da xac thuc Pi 5 ({parsed['hostname'] or target_host}) khop MAC {norm_expected} ({latency_ms} ms)."
                if matched
                else f"Canh bao: MAC dang ky ({norm_expected}) KHONG khop Pi 5 ({parsed['primary_mac'] or 'N/A'})."
            )
        else:
            result["verified"] = bool(parsed["primary_mac"])
            result["message"] = (
                f"Pi 5 Online ({latency_ms} ms) - phat hien MAC {parsed['primary_mac']}."
                if parsed["primary_mac"]
                else f"Pi 5 Online ({latency_ms} ms)."
            )
    except paramiko.AuthenticationException:
        result["auth_error"] = "SSH_AUTH_FAILED"
        result["message"] = (
            f"Pi 5 dang Online ({latency_ms} ms) nhung chua xac thuc duoc SSH key/mat khau de doc MAC."
        )
    except Exception as exc:
        result["auth_error"] = type(exc).__name__
        result["message"] = f"Pi 5 mo cong :{target_port} nhung loi doc thong tin phan cung: {exc}"
    finally:
        if client is not None:
            client.close()

    return result
