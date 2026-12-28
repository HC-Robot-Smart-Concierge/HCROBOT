"""Raspberry Pi 5 Wi-Fi management over SSH via NetworkManager (nmcli).

Supports:
- Scanning nearby Wi-Fi networks and listing saved profiles with autoconnect priorities.
- Updating autoconnect priority of saved Wi-Fi profiles without dropping connection.
- Safe detached Wi-Fi switching with optional automatic priority promotion and
  automatic rollback to the previous Wi-Fi profile if connectivity is not restored.
"""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import json
import time
from typing import Any, Dict, Literal, Optional

from pydantic import BaseModel, Field, model_validator

from app.core.config import settings
from app.services.hardware.pi5_ssh_service import create_ssh_client


class Pi5WifiConnectRequest(BaseModel):
    ssid: str = Field(..., min_length=1, max_length=128)
    password: Optional[str] = Field(None, max_length=128)
    connection_name: Optional[str] = Field(None, max_length=128)
    make_highest_priority: bool = True
    target_priority: Optional[int] = Field(None, ge=-999, le=999)
    auto_rollback: bool = True
    rollback_timeout_sec: int = Field(40, ge=15, le=120)


class Pi5WifiPriorityUpdateRequest(BaseModel):
    connection_name: str = Field(..., min_length=1, max_length=128)
    priority: int = Field(..., ge=-999, le=999)
    autoconnect: bool = True


class Pi5WifiAddProfileRequest(BaseModel):
    ssid: str = Field(..., min_length=1, max_length=128)
    security: Literal["wpa-psk", "open"] = "wpa-psk"
    password: Optional[str] = Field(None, max_length=128)
    connection_name: Optional[str] = Field(None, max_length=128)
    priority: int = Field(100, ge=-999, le=999)
    autoconnect: bool = True
    hidden: bool = False

    @model_validator(mode="after")
    def validate_security_and_password(self):
        self.ssid = self.ssid.strip()
        if not self.ssid:
            raise ValueError("Tên mạng Wi-Fi (SSID) không được để trống.")
        if self.connection_name is not None:
            self.connection_name = self.connection_name.strip() or None
        if self.security == "wpa-psk":
            pwd = self.password or ""
            if len(pwd) < 8 or len(pwd) > 63:
                raise ValueError("Mật khẩu Wi-Fi WPA2/WPA3 phải từ 8 đến 63 ký tự.")
        else:
            self.password = None
        return self


_SSH_WIFI_ADAPTER = r"""
import json, re, time
from pathlib import Path

def monitored_adapter():
    try:
        state = json.loads(Path("/run/hcrobot-wifi-adapter.json").read_text())
        iface = state["interface"]
        if (0 <= time.time() - state["ts"] <= 45 and isinstance(iface, str)
                and re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,14}", iface)
                and (Path("/sys/class/net") / iface).is_dir()):
            return iface
    except (KeyError, OSError, TypeError, ValueError):
        pass
    return None

wifi_iface = monitored_adapter()
"""


_SSH_WIFI_SCAN_SCRIPT = _SSH_WIFI_ADAPTER + r"""
import json, os, socket, subprocess, sys
from pathlib import Path

rescan = (sys.argv[1] if len(sys.argv) > 1 else "1") == "1"
SUDO_PW = sys.stdin.readline().rstrip("\r\n")
STATUS_FILE = Path("/tmp/hcrobot_wifi_switch_status.json")

def run_nmcli(args, timeout=12):
    proc = subprocess.run(["nmcli", *args], capture_output=True, text=True, timeout=timeout)
    if proc.returncode != 0 and any(k in (proc.stderr or "").lower() for k in ("not authorized", "permission", "insufficient privileges")):
        proc = subprocess.run(["sudo", "-n", "nmcli", *args], capture_output=True, text=True, timeout=timeout)
        if proc.returncode != 0 and SUDO_PW:
            proc = subprocess.run(["sudo", "-S", "-p", "", "nmcli", *args], input=SUDO_PW + "\n", capture_output=True, text=True, timeout=timeout)
    return proc

def split_terse(line):
    fields = []
    buf = []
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

def parse_int(val, default=0):
    try:
        return int(str(val).strip())
    except Exception:
        return default

# Detect wifi interface
dev_proc = run_nmcli(["-t", "-f", "DEVICE,TYPE,STATE,CONNECTION", "dev", "status"], timeout=6)
if not wifi_iface and dev_proc.returncode == 0:
    for raw in dev_proc.stdout.splitlines():
        if not raw.strip():
            continue
        parts = split_terse(raw)
        if len(parts) >= 4 and parts[1] == "wifi":
            wifi_iface = parts[0]
            break

# Saved Wi-Fi profiles + priority + autoconnect
saved_profiles = []
con_proc = run_nmcli(["-t", "-f", "NAME,UUID,TYPE,DEVICE", "connection", "show"], timeout=8)
if con_proc.returncode == 0:
    for raw in con_proc.stdout.splitlines():
        if not raw.strip():
            continue
        parts = split_terse(raw)
        if len(parts) < 4:
            continue
        name, uuid, ctype, device = parts[0], parts[1], parts[2], parts[3]
        if ctype != "802-11-wireless":
            continue
        detail = run_nmcli(
            ["-t", "-f", "802-11-wireless.ssid,connection.autoconnect,connection.autoconnect-priority", "connection", "show", "uuid", uuid],
            timeout=5,
        )
        ssid = name
        autoconnect = True
        priority = 0
        if detail.returncode == 0:
            for dline in detail.stdout.splitlines():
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
        saved_profiles.append({
            "name": name,
            "ssid": ssid,
            "uuid": uuid,
            "device": device or None,
            "active": device == wifi_iface if wifi_iface else bool(device and device != "--"),
            "autoconnect": autoconnect,
            "priority": priority,
        })

# Nearby Wi-Fi scan
wifi_args = ["-t", "-f", "IN-USE,SSID,SIGNAL,SECURITY,FREQ", "dev", "wifi", "list"]
if wifi_iface:
    wifi_args.extend(["ifname", wifi_iface])
if rescan:
    wifi_args.extend(["--rescan", "yes"])
else:
    wifi_args.extend(["--rescan", "no"])
scan_proc = run_nmcli(wifi_args, timeout=14)
if scan_proc.returncode != 0 and rescan:
    scan_proc = run_nmcli([*wifi_args[:-1], "no"], timeout=8)

by_ssid = {}
active_ssid = None
active_signal = None
if scan_proc.returncode == 0:
    for raw in scan_proc.stdout.splitlines():
        if not raw.strip():
            continue
        parts = split_terse(raw)
        if len(parts) < 4:
            continue
        in_use = parts[0].strip() == "*"
        ssid = parts[1].strip()
        if not ssid:
            continue
        signal = parse_int(parts[2], 0)
        security = (parts[3] or "").strip() or "Open"
        freq = (parts[4] if len(parts) > 4 else "").strip()
        if in_use:
            active_ssid = ssid
            active_signal = signal
        prev = by_ssid.get(ssid)
        if prev is None or in_use or (not prev["in_use"] and signal > prev["signal"]):
            by_ssid[ssid] = {
                "ssid": ssid,
                "signal": signal,
                "security": security,
                "freq": freq,
                "in_use": in_use,
            }

saved_by_ssid = {}
active_connection = None
for p in saved_profiles:
    if p["active"]:
        active_connection = p["name"]
        if not active_ssid:
            active_ssid = p["ssid"]
    existing = saved_by_ssid.get(p["ssid"])
    if existing is None or p["active"] or p["priority"] > existing["priority"]:
        saved_by_ssid[p["ssid"]] = p

for p in saved_profiles:
    hit = by_ssid.get(p["ssid"])
    p["in_range"] = hit is not None
    p["signal"] = hit["signal"] if hit else None
    p["security"] = hit["security"] if hit else None

saved_profiles.sort(key=lambda x: (not x["active"], -x["priority"], x["name"].lower()))

available_networks = []
for ssid, item in by_ssid.items():
    prof = saved_by_ssid.get(ssid)
    available_networks.append({
        **item,
        "saved": prof is not None,
        "connection_name": prof["name"] if prof else None,
        "uuid": prof["uuid"] if prof else None,
        "priority": prof["priority"] if prof else None,
        "autoconnect": prof["autoconnect"] if prof else None,
    })
available_networks.sort(key=lambda x: (not x["in_use"], not x["saved"], -x["signal"], x["ssid"].lower()))

last_switch = None
if STATUS_FILE.is_file():
    try:
        last_switch = json.loads(STATUS_FILE.read_text(encoding="utf-8"))
    except Exception:
        last_switch = None

print(json.dumps({
    "ok": True,
    "hostname": socket.gethostname(),
    "interface": wifi_iface,
    "active_ssid": active_ssid,
    "active_connection": active_connection,
    "active_signal": active_signal,
    "saved_networks": saved_profiles,
    "available_networks": available_networks,
    "last_switch": last_switch,
}, ensure_ascii=False))
"""


_SSH_WIFI_PRIORITY_SCRIPT = r"""
import base64, json, subprocess, sys

SUDO_PW = sys.stdin.readline().rstrip("\r\n")
payload = json.loads(base64.b64decode(sys.argv[1]).decode("utf-8"))
conn_name = str(payload["connection_name"]).strip()
priority = int(payload["priority"])
autoconnect = "yes" if payload.get("autoconnect", True) else "no"

def run_nmcli(args, timeout=10):
    proc = subprocess.run(["nmcli", *args], capture_output=True, text=True, timeout=timeout)
    if proc.returncode != 0 and any(k in (proc.stderr or "").lower() for k in ("not authorized", "permission", "insufficient privileges")):
        proc = subprocess.run(["sudo", "-n", "nmcli", *args], capture_output=True, text=True, timeout=timeout)
        if proc.returncode != 0 and SUDO_PW:
            proc = subprocess.run(["sudo", "-S", "-p", "", "nmcli", *args], input=SUDO_PW + "\n", capture_output=True, text=True, timeout=timeout)
    return proc

proc = run_nmcli([
    "connection", "modify", conn_name,
    "connection.autoconnect", autoconnect,
    "connection.autoconnect-priority", str(priority),
])
if proc.returncode != 0:
    print(json.dumps({"ok": False, "error": (proc.stderr or proc.stdout or "nmcli modify failed").strip()}))
    sys.exit(0)

print(json.dumps({
    "ok": True,
    "connection_name": conn_name,
    "priority": priority,
    "autoconnect": autoconnect == "yes",
}, ensure_ascii=False))
"""


_SSH_WIFI_SWITCH_LAUNCHER = _SSH_WIFI_ADAPTER + r"""
import base64, json, subprocess, sys
from pathlib import Path

SUDO_PW = sys.stdin.readline().rstrip("\r\n")
payload = json.loads(base64.b64decode(sys.argv[1]).decode("utf-8"))
STATUS_FILE = Path("/tmp/hcrobot_wifi_switch_status.json")
WORKER_FILE = Path("/tmp/hcrobot_wifi_switch_worker.py")

def run_nmcli(args, timeout=10):
    proc = subprocess.run(["nmcli", *args], capture_output=True, text=True, timeout=timeout)
    if proc.returncode != 0 and any(k in (proc.stderr or "").lower() for k in ("not authorized", "permission", "insufficient privileges")):
        proc = subprocess.run(["sudo", "-n", "nmcli", *args], capture_output=True, text=True, timeout=timeout)
        if proc.returncode != 0 and SUDO_PW:
            proc = subprocess.run(["sudo", "-S", "-p", "", "nmcli", *args], input=SUDO_PW + "\n", capture_output=True, text=True, timeout=timeout)
    return proc

def split_terse(line):
    fields, buf, esc = [], [], False
    for ch in line:
        if esc:
            buf.append(ch); esc = False
        elif ch == "\\":
            esc = True
        elif ch == ":":
            fields.append("".join(buf)); buf = []
        else:
            buf.append(ch)
    fields.append("".join(buf))
    return fields

def parse_int(val, default=0):
    try:
        return int(str(val).strip())
    except Exception:
        return default

# Gather saved Wi-Fi profiles to compute target priority and remember previous connection
saved = []
con_proc = run_nmcli(["-t", "-f", "NAME,UUID,TYPE,DEVICE", "connection", "show"], timeout=8)
if con_proc.returncode != 0:
    print(json.dumps({"ok": False, "error": (con_proc.stderr or "Không thể đọc danh sách NetworkManager").strip()}))
    sys.exit(0)

for raw in con_proc.stdout.splitlines():
    if not raw.strip():
        continue
    parts = split_terse(raw)
    if len(parts) < 4 or parts[2] != "802-11-wireless":
        continue
    name, uuid, device = parts[0], parts[1], parts[3]
    det = run_nmcli(["-t", "-f", "802-11-wireless.ssid,connection.autoconnect,connection.autoconnect-priority", "connection", "show", "uuid", uuid], timeout=5)
    ssid, autoconnect, pri = name, True, 0
    if det.returncode == 0:
        for dline in det.stdout.splitlines():
            if ":" not in dline: continue
            k, v = dline.split(":", 1)
            k, v = k.strip(), v.strip()
            if k == "802-11-wireless.ssid" and v:
                ssid = v
            elif k == "connection.autoconnect":
                autoconnect = v.lower() in ("yes", "true", "1")
            elif k == "connection.autoconnect-priority":
                pri = parse_int(v, 0)
    if wifi_iface and device not in ("", "--", wifi_iface):
        continue
    saved.append({"name": name, "ssid": ssid, "uuid": uuid, "active": bool(device and device != "--"), "autoconnect": autoconnect, "priority": pri})

target_ssid = str(payload["ssid"]).strip()
requested_conn = (payload.get("connection_name") or "").strip() or None
password = payload.get("password")
make_highest = bool(payload.get("make_highest_priority", True))
explicit_pri = payload.get("target_priority")
auto_rollback = bool(payload.get("auto_rollback", True))
rollback_timeout = int(payload.get("rollback_timeout_sec", 40))

prev_active = next((p for p in saved if p["active"]), None)
existing_target = None
if requested_conn:
    existing_target = next((p for p in saved if p["name"] == requested_conn), None)
if existing_target is None:
    matches = [p for p in saved if p["ssid"] == target_ssid]
    if matches:
        matches.sort(key=lambda x: (not x["active"], -x["priority"]))
        existing_target = matches[0]

max_other_pri = max([p["priority"] for p in saved if existing_target is None or p["uuid"] != existing_target["uuid"]], default=0)
if explicit_pri is not None:
    new_priority = int(explicit_pri)
elif make_highest:
    base_pri = existing_target["priority"] if existing_target else 0
    new_priority = max(base_pri, max_other_pri + 10, 100)
    if new_priority > 999:
        new_priority = 999
else:
    new_priority = existing_target["priority"] if existing_target else 0

plan = {
    "interface": wifi_iface,
    "target_ssid": target_ssid,
    "target_connection": existing_target["name"] if existing_target else None,
    "target_uuid": existing_target["uuid"] if existing_target else None,
    "target_old_priority": existing_target["priority"] if existing_target else None,
    "target_old_autoconnect": existing_target["autoconnect"] if existing_target else None,
    "new_priority": new_priority,
    "apply_priority": bool(explicit_pri is not None or make_highest),
    "password": password,
    "prev_connection": prev_active["name"] if prev_active else None,
    "prev_ssid": prev_active["ssid"] if prev_active else None,
    "prev_priority": prev_active["priority"] if prev_active else None,
    "auto_rollback": auto_rollback,
    "rollback_timeout_sec": rollback_timeout,
    "sudo_password": SUDO_PW,
}

worker_code = r'''
import json, socket, subprocess, sys, time
from datetime import datetime, timezone
from pathlib import Path

STATUS_FILE = Path("/tmp/hcrobot_wifi_switch_status.json")
plan = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
ifargs = ["ifname", plan["interface"]] if plan.get("interface") else []
try:
    Path(sys.argv[1]).unlink()
except OSError:
    pass

def now_iso():
    return datetime.now(timezone.utc).isoformat()

def write_status(state, message, **extra):
    data = {
        "state": state,
        "message": message,
        "target_ssid": plan["target_ssid"],
        "prev_ssid": plan["prev_ssid"],
        "new_priority": plan["new_priority"],
        "auto_rollback": plan["auto_rollback"],
        "updated_at": now_iso(),
        **extra,
    }
    try:
        STATUS_FILE.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    except OSError:
        pass

def run_nmcli(args, timeout=25):
    proc = subprocess.run(["nmcli", *args], capture_output=True, text=True, timeout=timeout)
    if proc.returncode != 0 and any(k in (proc.stderr or "").lower() for k in ("not authorized", "permission", "insufficient privileges")):
        proc = subprocess.run(["sudo", "-n", "nmcli", *args], capture_output=True, text=True, timeout=timeout)
        sudo_pw = plan.get("sudo_password") or ""
        if proc.returncode != 0 and sudo_pw:
            proc = subprocess.run(["sudo", "-S", "-p", "", "nmcli", *args], input=sudo_pw + "\n", capture_output=True, text=True, timeout=timeout)
    return proc

def check_connectivity(expected_ssid):
    # 1. Confirm Wi-Fi active on expected SSID
    w = run_nmcli(["-t", "-f", "ACTIVE,SSID", "dev", "wifi", "list", *ifargs, "--rescan", "no"], timeout=8)
    on_target = False
    if w.returncode == 0:
        for line in w.stdout.splitlines():
            if line.startswith("yes:") and line[4:].replace("\\:", ":") == expected_ssid:
                on_target = True
                break
    if not on_target:
        return False, "wifi_not_active"

    # 2. Check Tailscale running or outbound TCP reachability
    try:
        ts = subprocess.run(["tailscale", "status", "--json"], capture_output=True, text=True, timeout=5)
        if ts.returncode == 0:
            info = json.loads(ts.stdout)
            if info.get("BackendState") == "Running":
                self_node = info.get("Self") or {}
                if self_node.get("Online"):
                    return True, "tailscale_online"
    except Exception:
        pass

    for host, port in (("1.1.1.1", 443), ("8.8.8.8", 53)):
        try:
            with socket.create_connection((host, port), timeout=3):
                return True, f"tcp_{host}"
        except OSError:
            pass
    return False, "no_internet_or_tailscale"

def rollback(reason, created_conn_name=None):
    write_status("rolling_back", f"Không xác nhận được kết nối mới ({reason}), đang quay lại {plan['prev_ssid'] or plan['prev_connection']}...")
    if created_conn_name:
        run_nmcli(["connection", "delete", created_conn_name], timeout=10)
    elif plan["target_connection"] and plan["apply_priority"] and plan["target_old_priority"] is not None:
        run_nmcli([
            "connection", "modify", plan["target_connection"],
            "connection.autoconnect", "yes" if plan["target_old_autoconnect"] else "no",
            "connection.autoconnect-priority", str(plan["target_old_priority"]),
        ], timeout=10)
    if plan["prev_connection"]:
        run_nmcli(["connection", "up", plan["prev_connection"], *ifargs], timeout=25)
    write_status("rolled_back", f"Đã tự động quay lại Wi-Fi cũ ({plan['prev_ssid'] or plan['prev_connection']}). Lý do: {reason}", reason=reason)

time.sleep(0.8)
write_status("switching", f"Đang chuyển Wi-Fi sang {plan['target_ssid']}...")

created_conn = None
activated_conn = plan["target_connection"]
try:
    if activated_conn:
        if plan.get("password"):
            run_nmcli(["connection", "modify", activated_conn, "wifi-sec.key-mgmt", "wpa-psk", "wifi-sec.psk", plan["password"]], timeout=10)
        if plan["apply_priority"]:
            run_nmcli([
                "connection", "modify", activated_conn,
                "connection.autoconnect", "yes",
                "connection.autoconnect-priority", str(plan["new_priority"]),
            ], timeout=10)
        up = run_nmcli(["connection", "up", activated_conn, *ifargs], timeout=25)
        if up.returncode != 0:
            err = (up.stderr or up.stdout or "nmcli connection up failed").strip()
            if plan["auto_rollback"] and plan["prev_connection"] and plan["prev_connection"] != activated_conn:
                rollback(err)
            else:
                write_status("failed", err, reason=err)
            sys.exit(0)
    else:
        cmd = ["dev", "wifi", "connect", plan["target_ssid"], *ifargs]
        if plan.get("password"):
            cmd.extend(["password", plan["password"]])
        up = run_nmcli(cmd, timeout=25)
        if up.returncode != 0:
            err = (up.stderr or up.stdout or "nmcli dev wifi connect failed").strip()
            if plan["auto_rollback"] and plan["prev_connection"]:
                rollback(err)
            else:
                write_status("failed", err, reason=err)
            sys.exit(0)
        created_conn = plan["target_ssid"]
        if plan["apply_priority"]:
            run_nmcli([
                "connection", "modify", plan["target_ssid"],
                "connection.autoconnect", "yes",
                "connection.autoconnect-priority", str(plan["new_priority"]),
            ], timeout=10)

    deadline = time.monotonic() + max(15, int(plan["rollback_timeout_sec"]))
    last_reason = "timeout"
    while time.monotonic() < deadline:
        ok, detail = check_connectivity(plan["target_ssid"])
        if ok:
            write_status("connected", f"Đã chuyển sang Wi-Fi {plan['target_ssid']} (priority {plan['new_priority']}) thành công.", verify_detail=detail)
            sys.exit(0)
        last_reason = detail
        time.sleep(3)

    if plan["auto_rollback"] and plan["prev_connection"] and plan["prev_connection"] != activated_conn:
        rollback(last_reason, created_conn_name=created_conn)
    else:
        write_status("warning", f"Đã chuyển sang {plan['target_ssid']} nhưng chưa xác nhận được Tailscale/Internet ({last_reason}).", reason=last_reason)
except Exception as exc:
    if plan["auto_rollback"] and plan["prev_connection"]:
        rollback(str(exc), created_conn_name=created_conn)
    else:
        write_status("failed", str(exc), reason=str(exc))
'''

plan_file = Path("/tmp/hcrobot_wifi_switch_plan.json")
plan_file.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
try:
    plan_file.chmod(0o600)
except OSError:
    pass

WORKER_FILE.write_text(worker_code, encoding="utf-8")
STATUS_FILE.write_text(json.dumps({
    "state": "scheduled",
    "message": f"Đã lên lịch chuyển sang {target_ssid}...",
    "target_ssid": target_ssid,
    "prev_ssid": plan["prev_ssid"],
    "new_priority": new_priority,
    "auto_rollback": auto_rollback,
}, ensure_ascii=False), encoding="utf-8")

subprocess.Popen(
    ["python3", str(WORKER_FILE), str(plan_file)],
    stdin=subprocess.DEVNULL,
    stdout=subprocess.DEVNULL,
    stderr=subprocess.DEVNULL,
    start_new_session=True,
)

print(json.dumps({
    "ok": True,
    "state": "switching",
    "target_ssid": target_ssid,
    "target_connection": plan["target_connection"] or target_ssid,
    "prev_ssid": plan["prev_ssid"],
    "prev_connection": plan["prev_connection"],
    "prev_priority": plan["prev_priority"],
    "new_priority": new_priority,
    "apply_priority": plan["apply_priority"],
    "auto_rollback": auto_rollback,
    "rollback_timeout_sec": rollback_timeout,
}, ensure_ascii=False))
"""


def _exec_remote_python(
    host: str,
    script: str,
    args: Optional[list[str]] = None,
    *,
    ssh_port: Optional[int] = None,
    timeout: float = 15.0,
) -> Dict[str, Any]:
    target_host = (host or "").strip()
    if not target_host:
        raise ValueError("Chưa cấu hình địa chỉ IP Pi 5 cho robot này.")
    port = ssh_port or settings.PI5_SSH_PORT or 22
    started = time.perf_counter()
    client = create_ssh_client(target_host, port=port, timeout=min(timeout, 10.0))
    try:
        script_b64 = base64.b64encode(script.encode("utf-8")).decode("ascii")
        extra_args = " ".join(f"'{a}'" for a in (args or []))
        cmd = f"python3 -c \"import base64,sys; exec(base64.b64decode('{script_b64}').decode())\" {extra_args}".strip()
        stdin, stdout, stderr = client.exec_command(cmd, timeout=timeout)
        sudo_pw = getattr(settings, "PI5_SSH_PASSWORD", "") or ""
        try:
            stdin.write(sudo_pw + "\n")
            stdin.flush()
            stdin.channel.shutdown_write()
        except Exception:
            pass
        out = stdout.read().decode("utf-8", errors="replace").strip()
        err = stderr.read().decode("utf-8", errors="replace").strip()
        latency_ms = round((time.perf_counter() - started) * 1000.0, 1)
        if not out:
            raise RuntimeError(err or "Pi 5 không trả về dữ liệu Wi-Fi qua SSH.")
        parsed = json.loads(out.splitlines()[-1])
        if not parsed.get("ok"):
            raise RuntimeError(parsed.get("error") or "Pi 5 báo lỗi khi thao tác NetworkManager (nmcli).")
        parsed["host"] = target_host
        parsed["latency_ms"] = latency_ms
        return parsed
    finally:
        client.close()


def scan_pi5_wifi(
    host: str,
    *,
    rescan: bool = True,
    ssh_port: Optional[int] = None,
    timeout: float = 18.0,
) -> Dict[str, Any]:
    """Scan nearby Wi-Fi networks and saved NetworkManager profiles on Pi 5."""
    res = _exec_remote_python(
        host,
        _SSH_WIFI_SCAN_SCRIPT,
        args=["1" if rescan else "0"],
        ssh_port=ssh_port,
        timeout=timeout,
    )
    res["checked_at"] = datetime.now(timezone.utc).isoformat()
    return res


def update_pi5_wifi_priority(
    host: str,
    *,
    connection_name: str,
    priority: int,
    autoconnect: bool = True,
    ssh_port: Optional[int] = None,
    timeout: float = 12.0,
) -> Dict[str, Any]:
    """Update autoconnect and autoconnect-priority for a saved Wi-Fi profile."""
    payload_b64 = base64.b64encode(
        json.dumps(
            {
                "connection_name": connection_name.strip(),
                "priority": int(priority),
                "autoconnect": bool(autoconnect),
            }
        ).encode("utf-8")
    ).decode("ascii")
    res = _exec_remote_python(
        host,
        _SSH_WIFI_PRIORITY_SCRIPT,
        args=[payload_b64],
        ssh_port=ssh_port,
        timeout=timeout,
    )
    res["updated_at"] = datetime.now(timezone.utc).isoformat()
    return res


def switch_pi5_wifi(
    host: str,
    *,
    ssid: str,
    password: Optional[str] = None,
    connection_name: Optional[str] = None,
    make_highest_priority: bool = True,
    target_priority: Optional[int] = None,
    auto_rollback: bool = True,
    rollback_timeout_sec: int = 40,
    ssh_port: Optional[int] = None,
    timeout: float = 15.0,
) -> Dict[str, Any]:
    """Trigger detached Wi-Fi switch on Pi 5 with priority update and auto-rollback."""
    payload_b64 = base64.b64encode(
        json.dumps(
            {
                "ssid": ssid.strip(),
                "password": password if password else None,
                "connection_name": connection_name.strip() if connection_name else None,
                "make_highest_priority": bool(make_highest_priority),
                "target_priority": int(target_priority) if target_priority is not None else None,
                "auto_rollback": bool(auto_rollback),
                "rollback_timeout_sec": int(rollback_timeout_sec),
            }
        ).encode("utf-8")
    ).decode("ascii")
    res = _exec_remote_python(
        host,
        _SSH_WIFI_SWITCH_LAUNCHER,
        args=[payload_b64],
        ssh_port=ssh_port,
        timeout=timeout,
    )
    res["requested_at"] = datetime.now(timezone.utc).isoformat()
    return res


_SSH_WIFI_ADD_PROFILE_SCRIPT = r"""
import base64, json, subprocess, sys

SUDO_PW = sys.stdin.readline().rstrip("\r\n")
payload = json.loads(base64.b64decode(sys.argv[1]).decode("utf-8"))
ssid = str(payload["ssid"]).strip()
conn_name = (payload.get("connection_name") or "").strip() or ssid
security = str(payload.get("security") or "wpa-psk").strip().lower()
password = payload.get("password")
priority = int(payload.get("priority", 100))
autoconnect = "yes" if payload.get("autoconnect", True) else "no"
hidden = bool(payload.get("hidden", False))

def run_nmcli(args, timeout=12):
    proc = subprocess.run(["nmcli", *args], capture_output=True, text=True, timeout=timeout)
    if proc.returncode != 0 and any(k in (proc.stderr or "").lower() for k in ("not authorized", "permission", "insufficient privileges")):
        proc = subprocess.run(["sudo", "-n", "nmcli", *args], capture_output=True, text=True, timeout=timeout)
        if proc.returncode != 0 and SUDO_PW:
            proc = subprocess.run(["sudo", "-S", "-p", "", "nmcli", *args], input=SUDO_PW + "\n", capture_output=True, text=True, timeout=timeout)
    return proc

def split_terse(line):
    fields, buf, esc = [], [], False
    for ch in line:
        if esc:
            buf.append(ch); esc = False
        elif ch == "\\":
            esc = True
        elif ch == ":":
            fields.append("".join(buf)); buf = []
        else:
            buf.append(ch)
    fields.append("".join(buf))
    return fields

# Prevent duplicating an existing saved Wi-Fi SSID or profile name
existing = run_nmcli(["-t", "-f", "NAME,UUID,TYPE", "connection", "show"], timeout=8)
if existing.returncode == 0:
    for raw in existing.stdout.splitlines():
        if not raw.strip():
            continue
        parts = split_terse(raw)
        if len(parts) < 3:
            continue
        ex_name, ex_uuid, ex_type = parts[0], parts[1], parts[2]
        if ex_type == "802-11-wireless":
            det = run_nmcli(["-t", "-f", "802-11-wireless.ssid", "connection", "show", "uuid", ex_uuid], timeout=5)
            ex_ssid = ex_name
            if det.returncode == 0:
                for dline in det.stdout.splitlines():
                    if ":" in dline:
                        k, v = dline.split(":", 1)
                        if k.strip() == "802-11-wireless.ssid" and v.strip():
                            ex_ssid = v.strip()
            if ex_ssid.lower() == ssid.lower():
                print(json.dumps({
                    "ok": False,
                    "error": f"Mạng Wi-Fi '{ssid}' đã được lưu sẵn trên Pi 5 (profile '{ex_name}'). Không thể tạo trùng.",
                }, ensure_ascii=False))
                sys.exit(0)
        if ex_name.lower() == conn_name.lower():
            print(json.dumps({
                "ok": False,
                "error": f"Mạng Wi-Fi / profile '{conn_name}' đã được lưu sẵn trên Pi 5. Không thể tạo trùng.",
            }, ensure_ascii=False))
            sys.exit(0)

cmd = [
    "connection", "add",
    "type", "wifi",
    "ifname", "*",
    "con-name", conn_name,
    "ssid", ssid,
    "connection.autoconnect", autoconnect,
    "connection.autoconnect-priority", str(priority),
]
if hidden:
    cmd.extend(["802-11-wireless.hidden", "yes"])
if security == "wpa-psk":
    cmd.extend(["wifi-sec.key-mgmt", "wpa-psk", "wifi-sec.psk", str(password)])

proc = run_nmcli(cmd, timeout=12)
if proc.returncode != 0:
    print(json.dumps({"ok": False, "error": (proc.stderr or proc.stdout or "nmcli connection add failed").strip()}, ensure_ascii=False))
    sys.exit(0)

print(json.dumps({
    "ok": True,
    "connection_name": conn_name,
    "ssid": ssid,
    "security": security,
    "priority": priority,
    "autoconnect": autoconnect == "yes",
    "hidden": hidden,
}, ensure_ascii=False))
"""


def add_pi5_wifi_profile(
    host: str,
    *,
    ssid: str,
    security: str = "wpa-psk",
    password: Optional[str] = None,
    connection_name: Optional[str] = None,
    priority: int = 100,
    autoconnect: bool = True,
    hidden: bool = False,
    ssh_port: Optional[int] = None,
    timeout: float = 15.0,
) -> Dict[str, Any]:
    """Pre-save a Wi-Fi profile on Pi 5 without disconnecting the active network."""
    payload_b64 = base64.b64encode(
        json.dumps(
            {
                "ssid": ssid.strip(),
                "security": security,
                "password": password if security == "wpa-psk" else None,
                "connection_name": connection_name.strip() if connection_name else None,
                "priority": int(priority),
                "autoconnect": bool(autoconnect),
                "hidden": bool(hidden),
            }
        ).encode("utf-8")
    ).decode("ascii")
    res = _exec_remote_python(
        host,
        _SSH_WIFI_ADD_PROFILE_SCRIPT,
        args=[payload_b64],
        ssh_port=ssh_port,
        timeout=timeout,
    )
    res["created_at"] = datetime.now(timezone.utc).isoformat()
    return res


_SSH_WIFI_DELETE_PROFILE_SCRIPT = r"""
import base64, json, subprocess, sys

SUDO_PW = sys.stdin.readline().rstrip("\r\n")
payload = json.loads(base64.b64decode(sys.argv[1]).decode("utf-8"))
conn_name = (payload.get("connection_name") or "").strip()
conn_uuid = (payload.get("uuid") or "").strip()

def run_nmcli(args, timeout=12):
    proc = subprocess.run(["nmcli", *args], capture_output=True, text=True, timeout=timeout)
    if proc.returncode != 0 and any(k in (proc.stderr or "").lower() for k in ("not authorized", "permission", "insufficient privileges")):
        proc = subprocess.run(["sudo", "-n", "nmcli", *args], capture_output=True, text=True, timeout=timeout)
        if proc.returncode != 0 and SUDO_PW:
            proc = subprocess.run(["sudo", "-S", "-p", "", "nmcli", *args], input=SUDO_PW + "\n", capture_output=True, text=True, timeout=timeout)
    return proc

def split_terse(line):
    fields, buf, esc = [], [], False
    for ch in line:
        if esc:
            buf.append(ch); esc = False
        elif ch == "\\":
            esc = True
        elif ch == ":":
            fields.append("".join(buf)); buf = []
        else:
            buf.append(ch)
    fields.append("".join(buf))
    return fields

# Block deleting the currently active Wi-Fi connection to prevent remote lockout
active_proc = run_nmcli(["-t", "-f", "NAME,UUID,TYPE,DEVICE", "connection", "show", "--active"], timeout=8)
if active_proc.returncode == 0:
    for raw in active_proc.stdout.splitlines():
        if not raw.strip():
            continue
        parts = split_terse(raw)
        if len(parts) < 4 or parts[2] != "802-11-wireless":
            continue
        a_name, a_uuid = parts[0], parts[1]
        if (conn_uuid and a_uuid == conn_uuid) or (conn_name and a_name == conn_name):
            print(json.dumps({
                "ok": False,
                "error": f"Không thể xóa mạng Wi-Fi đang kết nối ('{a_name}'). Hãy chuyển sang mạng khác trước khi xóa.",
            }, ensure_ascii=False))
            sys.exit(0)

if conn_uuid:
    proc = run_nmcli(["connection", "delete", "uuid", conn_uuid], timeout=12)
elif conn_name:
    proc = run_nmcli(["connection", "delete", conn_name], timeout=12)
else:
    print(json.dumps({"ok": False, "error": "Thiếu tên hoặc UUID của profile Wi-Fi cần xóa."}, ensure_ascii=False))
    sys.exit(0)

if proc.returncode != 0:
    print(json.dumps({"ok": False, "error": (proc.stderr or proc.stdout or "nmcli connection delete failed").strip()}, ensure_ascii=False))
    sys.exit(0)

print(json.dumps({
    "ok": True,
    "connection_name": conn_name,
    "uuid": conn_uuid or None,
}, ensure_ascii=False))
"""


def delete_pi5_wifi_profile(
    host: str,
    *,
    connection_name: str = "",
    uuid: Optional[str] = None,
    ssh_port: Optional[int] = None,
    timeout: float = 12.0,
) -> Dict[str, Any]:
    """Delete an inactive saved Wi-Fi profile from NetworkManager on Pi 5."""
    payload_b64 = base64.b64encode(
        json.dumps(
            {
                "connection_name": (connection_name or "").strip(),
                "uuid": (uuid or "").strip() or None,
            }
        ).encode("utf-8")
    ).decode("ascii")
    res = _exec_remote_python(
        host,
        _SSH_WIFI_DELETE_PROFILE_SCRIPT,
        args=[payload_b64],
        ssh_port=ssh_port,
        timeout=timeout,
    )
    res["deleted_at"] = datetime.now(timezone.utc).isoformat()
    return res
