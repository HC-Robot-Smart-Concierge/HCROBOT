import json
from pathlib import Path
import sys
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import wifi_watchdog as wd


@pytest.fixture
def radio(monkeypatch, tmp_path):
    s = SimpleNamespace(idle=True, manual=False, active="lab", scanned=0, switches=[],
                        backend=True, mqtt=True, online=False, after_scan=None, after_switch=None)
    def profiles(_):
        return [dict(name=name, ssid=name, uuid=name, priority=1, active=name == s.active,
                     device="wlan0" if name == s.active else "--")
                for name in ("lab", "backup")]
    def scan(_, interface):
        assert interface == "wlan0"
        s.scanned += 1
        if s.after_scan:
            s.after_scan()
        return {"lab": 15, "backup": 80}
    def activate(uuid, iface):
        s.switches.append(uuid)
        s.active = uuid
        if s.after_switch:
            s.after_switch()
        return True
    monkeypatch.setattr(wd, "scan_nearby_ssids", scan)
    monkeypatch.setattr(wd.wifi_adapter, "current_interface", lambda: "wlan0")
    monkeypatch.setattr(wd, "get_wifi_device_state", lambda _, iface: (iface, "connected", s.active))
    monkeypatch.setattr(wd, "list_saved_wifi_profiles", profiles)
    monkeypatch.setattr(wd, "robot_idle", lambda: s.idle)
    monkeypatch.setattr(wd, "is_manual_switch_active", lambda *a, **kw: s.manual)
    monkeypatch.setattr(wd, "read_bssid", lambda iface: "aa:00:00:00:00:0" + ("1" if s.active == "lab" else "2"))
    monkeypatch.setattr(wd, "service_checks", lambda: {"backend": s.backend, "pi_mqtt": s.mqtt})
    s.wd = wd.WifiWatchdog(internet_checker=lambda: s.online or s.active == "backup", fail_threshold=1,
                           status_file=tmp_path / "status", sleep_fn=lambda seconds: None)
    s.wd._activate_profile = activate
    s.status = lambda: json.loads(s.wd.status_file.read_text(encoding="utf-8"))
    return s


def test_no_scan_or_switch_without_idle_confirmation(radio):
    radio.idle = False
    assert radio.wd.tick() == "deferred"
    assert radio.scanned == 0 and not radio.switches and not radio.wd.cooldowns
    radio.idle = True
    assert radio.wd.tick() == "switched"
    assert radio.switches == ["backup"] and radio.status()["bssid"].endswith("02")


@pytest.mark.parametrize("stage", ["scan", "switch"])
@pytest.mark.parametrize("reason", ["moving", "manual"])
def test_recheck_before_switch_and_rollback(radio, stage, reason):
    radio.backend = False
    def interrupt():
        if reason == "manual":
            radio.manual = True
        else:
            radio.idle = False
    setattr(radio, "after_" + stage, interrupt)
    assert radio.wd.tick() == "deferred"
    assert radio.switches == ([] if stage == "scan" else ["backup"])


@pytest.mark.parametrize("backend,mqtt", [(False, True), (True, False), (True, None)])
def test_internet_alone_does_not_prove_service_health(radio, backend, mqtt):
    radio.backend, radio.mqtt, radio.online = backend, mqtt, True
    assert radio.wd.tick() == "service_degraded"
    assert not radio.switches and radio.status()["internet"] is True
    assert radio.status()["backend"] is backend and radio.status()["pi_mqtt"] is mqtt
    radio.online = False
    assert radio.wd.tick() == "failover_failed"
    assert radio.switches == ["backup", "lab"]


def test_backend_requires_configured_health_response(monkeypatch):
    monkeypatch.delenv("HCROBOT_BACKEND_URL", raising=False)
    assert wd.backend_online() is None
    monkeypatch.setenv("HCROBOT_BACKEND_URL", "https://test.invalid/app/")
    def health(conn, path):
        assert conn.host == "test.invalid" and path == "/app/health"
        return {"system": "HC", "status": "online"}
    monkeypatch.setattr(wd, "_get_json", health)
    assert wd.backend_online() is True
    monkeypatch.setattr(wd, "_get_json", lambda *args: {})
    assert wd.backend_online() is False and wd.robot_idle() is False


def test_ap_changed_during_health_check(radio, monkeypatch):
    samples = iter(["aa", "bb"])
    monkeypatch.setattr(wd, "read_bssid", lambda _: next(samples))
    assert radio.wd.tick() == "ap_changed"
    assert not radio.scanned and not radio.switches
