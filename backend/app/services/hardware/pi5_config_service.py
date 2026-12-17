"""Read and push real hardware/runtime settings.yaml configuration to each Raspberry Pi 5.

Primary transport: Pi 5 HTTP API (`GET/PUT http://{host}:8000/api/v1/system/config`) which
updates `robot/settings.yaml` on disk AND hot-applies safety/motor/MQTT settings to runtime.
Automatic fallback: SSH (`paramiko`) reading/writing `~/HCROBOT/robot/settings.yaml` when the
Pi 5 HTTP API is offline or running an older `lidar_service.py` build.
"""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import json
import time
from typing import Any, Dict, List, Optional

import httpx
from pydantic import BaseModel, Field

from app.core.config import settings
from app.services.hardware.pi5_ssh_service import create_ssh_client


class Pi5ConfigUpdate(BaseModel):
    """Editable per-Pi 5 runtime & hardware configuration fields."""
    robot_id: Optional[str] = Field(None, min_length=1, max_length=60)
    robot_name: Optional[str] = Field(None, min_length=1, max_length=120)
    default_speed_percent: Optional[int] = Field(None, ge=20, le=100)
    invert_left_direction: Optional[bool] = None
    invert_right_direction: Optional[bool] = None
    front_stop_cm: Optional[float] = Field(None, ge=5.0, le=150.0)
    rear_stop_cm: Optional[float] = Field(None, ge=5.0, le=150.0)
    left_stop_cm: Optional[float] = Field(None, ge=5.0, le=150.0)
    right_stop_cm: Optional[float] = Field(None, ge=5.0, le=150.0)
    turn_clearance_cm: Optional[float] = Field(None, ge=0.0, le=80.0)
    lidar_safety: Optional[bool] = None
    mqtt_enabled: Optional[bool] = None
    mqtt_broker_host: Optional[str] = Field(None, min_length=1, max_length=120)
    mqtt_broker_port: Optional[int] = Field(None, ge=1, le=65535)
    sensor_interval_sec: Optional[float] = Field(None, ge=0.2, le=10.0)
    hardware_interval_sec: Optional[float] = Field(None, ge=0.5, le=30.0)


_SSH_PY_SCRIPT = r"""
import base64, json, os, socket, sys
from pathlib import Path

try:
    import yaml
except ImportError:
    print(json.dumps({"ok": False, "error": "PyYAML chưa được cài trên Pi 5"}))
    sys.exit(0)

candidates = [
    Path.home() / "HCROBOT" / "robot" / "settings.yaml",
    Path.home() / "HCROBOT" / "robot" / "config" / "settings.yaml",
    Path("/home/phuc/HCROBOT/robot/settings.yaml"),
]
cfg_path = next((p for p in candidates if p.is_file()), candidates[0])

def read_macs():
    macs = {}
    net = Path("/sys/class/net")
    if net.is_dir():
        for d in sorted(net.iterdir()):
            if d.name == "lo":
                continue
            addr = d / "address"
            try:
                v = addr.read_text(encoding="utf-8").strip().upper()
                if v and v != "00:00:00:00:00:00":
                    macs[d.name] = v
            except OSError:
                pass
    return macs

def extract(raw):
    r = raw.get("robot") if isinstance(raw.get("robot"), dict) else {}
    g = r.get("gpio") if isinstance(r.get("gpio"), dict) else {}
    s = r.get("safety") if isinstance(r.get("safety"), dict) else {}
    m = r.get("mqtt") if isinstance(r.get("mqtt"), dict) else {}
    return {
        "robot_id": str(r.get("id") or "hc_pi5_01"),
        "robot_name": str(r.get("name") or "HCRobot Concierge"),
        "default_speed_percent": int(g.get("default_speed_percent", 50)),
        "invert_left_direction": bool(g.get("invert_left_direction", False)),
        "invert_right_direction": bool(g.get("invert_right_direction", True)),
        "front_stop_cm": float(s.get("front_stop_cm", 15.0)),
        "rear_stop_cm": float(s.get("rear_stop_cm", 12.0)),
        "left_stop_cm": float(s.get("left_stop_cm", 15.0)),
        "right_stop_cm": float(s.get("right_stop_cm", 15.0)),
        "turn_clearance_cm": float(s.get("turn_clearance_cm", 6.0)),
        "lidar_safety": bool(s.get("lidar_safety", True)),
        "mqtt_enabled": bool(m.get("enabled", True)),
        "mqtt_broker_host": str(m.get("broker_host") or "127.0.0.1"),
        "mqtt_broker_port": int(m.get("broker_port", 1883)),
        "sensor_interval_sec": float(m.get("sensor_interval_sec", 0.5)),
        "hardware_interval_sec": float(m.get("hardware_interval_sec", 2.0)),
    }

raw = {}
if cfg_path.is_file():
    loaded = yaml.safe_load(cfg_path.read_text(encoding="utf-8"))
    if isinstance(loaded, dict):
        raw = loaded

mode = sys.argv[1] if len(sys.argv) > 1 else "get"
applied = []
if mode == "set":
    updates = json.loads(base64.b64decode(sys.argv[2]).decode("utf-8"))
    r = raw.setdefault("robot", {})
    g = r.setdefault("gpio", {})
    s = r.setdefault("safety", {})
    m = r.setdefault("mqtt", {})
    mapping = {
        "robot_id": (r, "id"),
        "robot_name": (r, "name"),
        "default_speed_percent": (g, "default_speed_percent"),
        "invert_left_direction": (g, "invert_left_direction"),
        "invert_right_direction": (g, "invert_right_direction"),
        "front_stop_cm": (s, "front_stop_cm"),
        "rear_stop_cm": (s, "rear_stop_cm"),
        "left_stop_cm": (s, "left_stop_cm"),
        "right_stop_cm": (s, "right_stop_cm"),
        "turn_clearance_cm": (s, "turn_clearance_cm"),
        "lidar_safety": (s, "lidar_safety"),
        "mqtt_enabled": (m, "enabled"),
        "mqtt_broker_host": (m, "broker_host"),
        "mqtt_broker_port": (m, "broker_port"),
        "sensor_interval_sec": (m, "sensor_interval_sec"),
        "hardware_interval_sec": (m, "hardware_interval_sec"),
    }
    for k, v in updates.items():
        if k in mapping and v is not None:
            section, key = mapping[k]
            section[key] = v
            applied.append(k)
    cfg_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = cfg_path.with_suffix(".yaml.tmp")
    tmp.write_text(yaml.safe_dump(raw, sort_keys=False, allow_unicode=True), encoding="utf-8")
    tmp.replace(cfg_path)
    reloaded = yaml.safe_load(cfg_path.read_text(encoding="utf-8"))
    raw = reloaded if isinstance(reloaded, dict) else raw

print(json.dumps({
    "ok": True,
    "config_path": str(cfg_path),
    "hostname": socket.gethostname(),
    "mac_addresses": read_macs(),
    "config": extract(raw),
    "applied_fields": applied,
    "verified_from_disk": True,
}))
"""


def _run_ssh_config_script(
    host: str,
    *,
    mode: str,
    updates: Optional[Dict[str, Any]] = None,
    ssh_port: Optional[int] = None,
    timeout: float = 8.0,
) -> Dict[str, Any]:
    port = ssh_port or settings.PI5_SSH_PORT or 22
    started = time.perf_counter()
    client = create_ssh_client(host, port=port, timeout=timeout)
    try:
        script_b64 = base64.b64encode(_SSH_PY_SCRIPT.encode("utf-8")).decode("ascii")
        if mode == "set":
            payload_b64 = base64.b64encode(json.dumps(updates or {}).encode("utf-8")).decode("ascii")
            cmd = f"python3 -c \"import base64,sys; exec(base64.b64decode('{script_b64}').decode())\" set '{payload_b64}'"
        else:
            cmd = f"python3 -c \"import base64,sys; exec(base64.b64decode('{script_b64}').decode())\" get"
        _, stdout, stderr = client.exec_command(cmd, timeout=timeout)
        out = stdout.read().decode("utf-8", errors="replace").strip()
        err = stderr.read().decode("utf-8", errors="replace").strip()
        latency_ms = round((time.perf_counter() - started) * 1000.0, 1)
        if not out:
            raise RuntimeError(err or "Pi 5 không trả về dữ liệu cấu hình qua SSH.")
        parsed = json.loads(out.splitlines()[-1])
        if not parsed.get("ok"):
            raise RuntimeError(parsed.get("error") or "Pi 5 báo lỗi đọc/ghi settings.yaml.")
        parsed["transport"] = "pi5_ssh_yaml"
        parsed["host"] = host
        parsed["latency_ms"] = latency_ms
        parsed["runtime_applied"] = []
        return parsed
    finally:
        client.close()


def fetch_pi5_config(
    host: str,
    *,
    api_port: int = 8000,
    ssh_port: Optional[int] = None,
    timeout: float = 5.0,
) -> Dict[str, Any]:
    """Fetch live configuration from Pi 5 via HTTP API, falling back to SSH."""
    target_host = (host or "").strip()
    if not target_host:
        raise ValueError("Chưa cấu hình địa chỉ IP Pi 5 cho robot này.")

    url = f"http://{target_host}:{api_port}/api/v1/system/config"
    started = time.perf_counter()
    http_error: Optional[str] = None
    try:
        with httpx.Client(timeout=timeout, trust_env=False) as client:
            resp = client.get(url)
            latency_ms = round((time.perf_counter() - started) * 1000.0, 1)
            if resp.status_code == 200:
                data = resp.json()
                return {
                    "ok": True,
                    "transport": "pi5_http_api",
                    "host": target_host,
                    "latency_ms": latency_ms,
                    "hostname": data.get("hostname"),
                    "mac_addresses": data.get("mac_addresses") or {},
                    "config_path": data.get("config_path"),
                    "config": data.get("config") or {},
                    "runtime": data.get("runtime") or {},
                    "checked_at": datetime.now(timezone.utc).isoformat(),
                }
            http_error = f"HTTP {resp.status_code}"
    except Exception as exc:
        http_error = str(exc)

    try:
        ssh_res = _run_ssh_config_script(target_host, mode="get", ssh_port=ssh_port, timeout=max(timeout, 6.0))
        ssh_res["checked_at"] = datetime.now(timezone.utc).isoformat()
        ssh_res["fallback_reason"] = http_error
        return ssh_res
    except Exception as ssh_exc:
        return {
            "ok": False,
            "transport": "offline",
            "host": target_host,
            "latency_ms": None,
            "config": None,
            "error": f"Không thể đọc cấu hình từ Pi 5 ({target_host}): HTTP={http_error}; SSH={ssh_exc}",
            "checked_at": datetime.now(timezone.utc).isoformat(),
        }


def apply_pi5_config(
    host: str,
    updates: Dict[str, Any],
    *,
    api_port: int = 8000,
    ssh_port: Optional[int] = None,
    timeout: float = 6.0,
) -> Dict[str, Any]:
    """Push config changes to Pi 5 (HTTP hot-apply + settings.yaml, fallback SSH settings.yaml)."""
    target_host = (host or "").strip()
    if not target_host:
        raise ValueError("Chưa cấu hình địa chỉ IP Pi 5 cho robot này.")

    url = f"http://{target_host}:{api_port}/api/v1/system/config"
    started = time.perf_counter()
    http_error: Optional[str] = None
    try:
        with httpx.Client(timeout=timeout, trust_env=False) as client:
            resp = client.put(url, json=updates)
            latency_ms = round((time.perf_counter() - started) * 1000.0, 1)
            if resp.status_code == 200:
                data = resp.json()
                return {
                    "ok": True,
                    "transport": "pi5_http_api",
                    "host": target_host,
                    "latency_ms": latency_ms,
                    "hostname": data.get("hostname"),
                    "mac_addresses": data.get("mac_addresses") or {},
                    "config_path": data.get("config_path"),
                    "config": data.get("config") or {},
                    "applied_fields": data.get("applied_fields") or list(updates.keys()),
                    "runtime_applied": data.get("runtime_applied") or [],
                    "verified_from_disk": bool(data.get("verified_from_disk", True)),
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }
            http_error = f"HTTP {resp.status_code}"
    except Exception as exc:
        http_error = str(exc)

    try:
        ssh_res = _run_ssh_config_script(
            target_host,
            mode="set",
            updates=updates,
            ssh_port=ssh_port,
            timeout=max(timeout, 8.0),
        )
        ssh_res["updated_at"] = datetime.now(timezone.utc).isoformat()
        ssh_res["fallback_reason"] = http_error
        return ssh_res
    except Exception as ssh_exc:
        return {
            "ok": False,
            "transport": "offline",
            "host": target_host,
            "latency_ms": None,
            "applied_fields": [],
            "runtime_applied": [],
            "verified_from_disk": False,
            "error": f"Không thể ghi cấu hình xuống Pi 5 ({target_host}): HTTP={http_error}; SSH={ssh_exc}",
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
