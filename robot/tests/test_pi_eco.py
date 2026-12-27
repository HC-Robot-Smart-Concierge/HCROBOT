import json
from pathlib import Path
import sys
import time
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.pi_eco import EcoController, ProcUsage
from mqtt_bridge import PiMQTTBridge


@pytest.fixture
def eco(tmp_path):
    return EcoController(tmp_path / "prefs" / "eco.json")


@pytest.mark.parametrize("power,metrics,weak,reason", [
    ({"ext5v_v": 4.80}, {}, False, "voltage_v"),
    ({"cpu_temp_c": 75}, {}, False, "temp_c"),
    ({}, {"cpu_pct": 85}, False, "cpu_pct"),
    ({}, {"ram_pct": 91}, False, "ram_pct"),
    ({}, {"swap_pages_sec": 300}, False, "swap_pages_sec"),
    ({}, {}, True, "wifi"),
])
def test_auto_requires_sustained_pressure_and_stable_recovery(eco, power, metrics, weak, reason):
    eco.update(0, power, metrics, weak)
    assert not eco.active
    eco.update(2, power, metrics, weak)
    assert eco.active and reason in eco.status()["reasons"]
    healthy = dict(cpu_pct=20, ram_pct=30, swap_pages_sec=1, swap_mb=999)
    for at in (4, 40):
        eco.update(at, {"ext5v_v": 4.87}, healthy)
        assert eco.active
    for at in (42, 71):
        eco.update(at, {"ext5v_v": 4.92, "cpu_temp_c": 64}, healthy)
        assert eco.active and eco.status()["recovering"]
    eco.update(72, {"ext5v_v": 4.92, "cpu_temp_c": 64}, healthy)
    assert not eco.active


def test_no_false_recovery_from_missing_voltage_or_old_warning(eco):
    eco.update(0, {"flags": {"under_voltage_occurred": True}}, {})
    assert not eco.active and not eco.undervoltage_now
    for at in (2, 4):
        eco.update(at, {"ext5v_v": 4.81}, {})
    eco.update(6, {}, {})
    eco.update(40, {}, {})
    assert eco.active and not eco.undervoltage_now


def test_manual_modes_persist_and_firmware_alarm_overrides_normal(eco):
    eco.update(0, {"ext5v_v": 5}, {})
    now = time.time()
    def change(mode, ts=now):
        return eco._apply({"ts": ts, "payload": {"mode": mode}})[0]

    assert change("eco") and eco.active
    assert change("eco") and not change("normal")  # duplicate delivery and conflicting timestamp
    saved = EcoController(eco.path)
    saved.load()
    saved.update(0, {}, {})
    assert saved.active and saved.mode == "eco"
    assert change("normal", now + .01)
    assert not change("eco") and not change("invalid", now + .02)
    assert not change("eco", now - 10) and not change("eco", now + 10)
    for at in (2, 4):
        eco.update(at, {"ext5v_v": 4.79}, {"cpu_pct": 97}, True)
        assert not eco.active
    eco.update(6, {"flags": {"under_voltage_now": True}}, {})
    assert eco.active and eco.status()["forced"] and eco.undervoltage_now
    eco.update(8, {"flags": {"throttled_now": True}}, {})
    assert eco.active and not eco.undervoltage_now
    eco.update(10, {"flags": {"under_voltage_occurred": True}}, {})
    assert not eco.active
    assert change("auto", now + .02) and eco.active


def test_no_success_on_persistence_failure(eco):
    eco.path.parent.write_text("not a directory")
    ok, detail = eco._apply({"payload": {"mode": "eco"}, "ts": time.time()})
    assert not ok and detail == "eco_save_failed" and eco.mode == "auto"


def test_linux_usage_uses_counter_deltas_not_swap_occupancy(tmp_path):
    proc = ProcUsage(tmp_path)
    assert proc.sample(0) == {}
    (tmp_path / "meminfo").write_text("MemTotal: 4096 kB\nMemAvailable: 1024 kB\nSwapFree: 1024 kB\nSwapTotal: 3072 kB")
    (tmp_path / "vmstat").write_text("pswpin 120\npswpout 80")
    (tmp_path / "stat").write_text("cpu 1 0 10 10 0 0 0 0 0 0")
    assert proc.sample(1) == {"ram_pct": 75, "swap_mb": 2}
    (tmp_path / "stat").write_text("cpu 6 0 10 25 0 0 0 0 0 0")
    (tmp_path / "vmstat").write_text("pswpin 120\npswpout 680")
    assert proc.sample(3) == {"ram_pct": 75, "swap_mb": 2, "cpu_pct": 25, "swap_pages_sec": 300}


def test_eco_keeps_motion_and_sensor_timing_and_rejects_wrong_commands(eco):
    safety = Mock()
    safety.status.return_value = {}
    pi = PiMQTTBridge(safety=safety, eco=eco, robot_id="sim", pose_provider=lambda: {})
    pi._publish_ack = Mock()
    for robot, retained in [("other", False), ("sim", True)]:
        command = dict(cmd_id="test", robot_id=robot, ts=time.time(), action="set_eco_mode", payload={"mode": "eco"})
        msg = SimpleNamespace(topic=pi.topic("cmd/system"), payload=json.dumps(command).encode(), retain=retained)
        pi._on_message(None, None, msg)
        assert not pi._publish_ack.call_args.args[1] and eco.commands.empty()

    assert pi._telemetry_intervals() == (.15, .5, 2)
    eco.update(0, {"hwmon_undervoltage": True}, {})
    assert pi._telemetry_intervals() == (.15, .5, 4)
    sensors = pi._build_sensor_telemetry()
    assert sensors["safety"]["undervoltage_now"] and sensors["eco_active"]
    safety.command.assert_not_called()
