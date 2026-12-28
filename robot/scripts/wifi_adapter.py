"""Identify the Wi-Fi uplink without assuming Linux interface numbering."""
import json
import os
from pathlib import Path
import re
import subprocess
import time
from functools import lru_cache

PREFERENCE = Path("/var/lib/hcrobot/wifi-adapter.json")
WATCH = Path("/run/hcrobot-wifi-adapter.json")
MODES = ("auto", "usb", "onboard")
NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,14}")


def _read(path):
    try:
        obj = json.loads(path.read_text())
        return obj if isinstance(obj, dict) else {}
    except (OSError, ValueError):
        return {}


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data))
    os.replace(tmp, path)


def preference():
    saved = _read(PREFERENCE)
    if saved.get("mode") in MODES and type(saved.get("ts")) in (int, float):
        return saved["mode"], saved["ts"]
    return "auto", 0


def save_preference(message):
    """Run on the telemetry worker. ACK means saved, never a claim that a route moved."""
    body, stamp = message.get("payload"), message.get("ts")
    mode = body.get("mode") if isinstance(body, dict) else None
    if mode not in MODES:
        return False, "invalid_wifi_adapter"
    prev, last = preference()
    if (type(stamp) not in (float, int) or not -1 <= time.time() - stamp <= 5
            or stamp < last or (stamp == last and mode != prev)):
        return False, "stale_wifi_adapter"
    status = snapshot()
    if (not status["controllable"] or status["state"] == "switching"
            or (mode != "auto" and not any(c["kind"] == mode for c in status["cards"]))):
        return False, "wifi_adapter_unavailable"
    if stamp != last:
        try:
            write_json(PREFERENCE, {"mode": mode, "ts": stamp})
        except OSError:
            return False, "wifi_adapter_save_failed"
    return True, "wifi_adapter:" + mode


def _routes(path):
    metrics = {}
    try:
        for row in path.read_text().splitlines()[1:]:
            cols = row.split()
            if len(cols) >= 8 and cols[1] == cols[7] == "00000000" and int(cols[3], 16) & 1:
                metrics[cols[0]] = min(int(cols[6]), metrics.get(cols[0], 2**32))
    except (OSError, ValueError):
        pass
    return metrics


@lru_cache(maxsize=1)
def _stations(names, window):
    try:
        raw = subprocess.run(["iw", "dev"], capture_output=True, text=True,
                             check=True, timeout=.6, env={**os.environ, "LC_ALL": "C"}).stdout
        devices = {}
        for block in re.split(r"(?m)^\s*Interface ", raw)[1:]:
            match = re.search(r"(?m)^\s*type (\S+)", block)
            if match:
                devices[block.splitlines()[0].strip()] = match[1]
        return devices
    except (OSError, subprocess.SubprocessError):
        return {}


def inventory(root=Path("/sys/class/net"), routes=Path("/proc/net/route")):
    try:
        devices = [p for p in root.iterdir() if NAME.fullmatch(p.name)
                   and ((p / "wireless").exists() or (p / "phy80211").exists())]
    except OSError:
        return []
    types = _stations(tuple(sorted(p.name for p in devices)), int(time.monotonic() // 5)) if devices else {}
    metrics = _routes(routes)
    cards = []
    for p in devices:
        if types.get(p.name, "managed") != "managed" or p.name.startswith("p2p-"):
            continue
        try:
            bus = (p / "device/subsystem").resolve().name
            kind = {"usb": "usb", "sdio": "onboard"}.get(bus, "unknown")
            connected = (p / "operstate").read_text().strip() == "up"
        except OSError:
            continue
        cards.append({"interface": p.name, "kind": kind, "connected": connected,
                      "metric": metrics.get(p.name) if connected else None})
    return cards


def choose(cards, mode, pin=None):
    """Observe the actual default route first. Preference breaks ties and guides recovery."""
    preferred = "usb" if mode == "auto" else mode
    def rank(card):
        metric = card["metric"]
        return (not card["connected"], metric is None, metric or 0,
                card["kind"] != preferred, card["interface"])
    available = sorted(cards, key=rank)
    current = next((c for c in available if not pin or c["interface"] == pin), None)
    target = next((c for c in available if c["kind"] == preferred), None)
    return current, target


def watch_status():
    status = _read(WATCH)
    stamp = status.get("ts")
    return status if type(stamp) in (float, int) and 0 <= time.time() - stamp <= 45 else {}


def snapshot():
    mode, changed = preference()
    watch = watch_status()
    cards = inventory()
    current, target = choose(cards, mode, watch.get("pin"))
    state = "unavailable" if not watch else "pending"
    if watch.get("pin"):
        state = "pinned"
    elif watch.get("state") == "switching":
        state = "switching"
    elif watch.get("changed_at") == changed and watch.get("interface") == (current or {}).get("interface"):
        state = watch.get("state", "pending")
    return {"interface": (current or {}).get("interface"), "kind": (current or {}).get("kind"),
            "routed": (current or {}).get("metric") is not None, "cards": cards,
            "mode": mode, "changed_at": changed, "state": state,
            "target": (target or {}).get("interface"), "controllable": bool(watch and not watch.get("pin")),
            "sampled_at": time.time()}


def current_interface():
    return snapshot()["interface"]
