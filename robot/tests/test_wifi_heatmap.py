import ast
import asyncio
import json
import os
from pathlib import Path
import sys
import threading
import time
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts import wifi_heatmap as heat


@pytest.fixture(autouse=True)
def mock_adapter(monkeypatch):
    card = dict(interface="wlan0", kind="unknown", state="active")
    monkeypatch.setattr(heat, "adapter_status", lambda: card)
    return card


@pytest.fixture
def survey(tmp_path, monkeypatch):
    s = SimpleNamespace(now=1700000000, dbm=-64, name="FPTU_Students",
                        msg={"type": "wifi_pose", "map": "lab", "version": "a", "pose": [-.1, 1.3]})
    def iw(*args):
        return (f"Connected to AA:BB:CC:DD:EE:01 (on wlan0)\n SSID: {s.name}\n signal: {s.dbm} dBm\n")
    monkeypatch.setattr(heat, "iw", iw)
    monkeypatch.setattr(heat, "time", SimpleNamespace(time=lambda: s.now, monotonic=lambda: s.now))
    s.path = tmp_path / "observations.db"
    s.store = heat.WifiHeatmap(s.path)
    s.sample = lambda: s.store.measure("pi", s.msg, s.now)
    s.read = lambda **kw: heat.WifiHeatmap(s.path).survey("pi", "lab", **kw)
    return s


def test_persists_only_measured_cells_and_aggregates_real_rssi(survey):
    s = survey
    assert not s.read()["cells"] and not s.path.exists()
    s.sample()
    s.now += 2
    s.sample()
    s.dbm = -82
    s.now += 30
    s.sample()
    assert s.read()["cells"] == [{"x": -.25, "y": 1.25, "dbm": -73, "count": 2, "seen": s.now}]
    assert s.read()["networks"] == ["FPTU_Students"]
    assert not s.store.survey("pi2", "lab")["cells"]
    assert not s.store.survey("pi", "hall")["cells"]
    s.now += heat.MAX_AGE + 1
    assert not s.read()["cells"]


def test_separate_radios_on_same_map_and_ssid(survey, mock_adapter, monkeypatch):
    mock_adapter.update(kind="usb", interface="wlx123")
    radio = heat.iw
    calls = []
    monkeypatch.setattr(heat, "iw", lambda iface, op: calls.append(iface) or radio())
    survey.sample()
    mock_adapter.update(kind="onboard", interface="wlan0")
    assert not survey.read()["cells"]
    survey.dbm = -85
    survey.sample()
    assert survey.read()["cells"][0]["dbm"] == -85
    mock_adapter.update(kind="usb", interface="wlx123")
    assert survey.read()["cells"][0]["dbm"] == -64
    assert calls == ["wlx123", "wlan0"]


def test_does_not_mix_map_versions_or_ssids(survey):
    s = survey
    s.sample()
    s.name = "Other"
    s.now += 3
    s.sample()
    s.msg["version"] = "b"
    s.now += 1
    s.msg["pose"] = [8, 4]
    s.sample()
    assert s.read()["version"] == "b" and s.read()["networks"] == ["Other"]
    assert s.read(version="a")["networks"] == ["Other", "FPTU_Students"]
    assert s.read(version="a", ssid="FPTU_Students")["cells"][0]["count"] == 1
    assert not s.read(ssid="FPTU_Students")["cells"]


def test_disconnected_is_not_fabricated_rssi_or_a_failed_command(survey, monkeypatch):
    monkeypatch.setattr(heat, "iw", lambda *args: "unavailable")
    survey.sample()
    assert not survey.path.exists()
    monkeypatch.setattr(heat, "iw", lambda *args: "Not connected.\n")
    survey.sample()
    assert survey.read()["networks"] == [""]
    assert survey.read(ssid="")["cells"][0]["dbm"] is None


@pytest.mark.parametrize("invalid", [{"pose": [None, 0]}, {"pose": [0, float("nan")]}, {"map": ""},
                                     {"type": "odom"}, {"pose": [True, False]}, {"pose": [1]}])
def test_rejects_invalid_or_delayed_observations(survey, invalid):
    s = survey
    s.store.measure("pi", s.msg, s.now - 2)
    s.store.measure("pi", {**s.msg, **invalid}, s.now)
    assert not s.path.exists()


def test_one_reply_per_probe_on_active_socket(survey):
    s = survey
    sampler = heat.PoseSampler(s.store, "pi")
    probe = sampler.probe(s.now)
    assert sampler.probe(s.now + 1) is None
    replies = [{"id": 9, "pose": [21, 21]}, {"id": probe["id"]}, {"id": probe["id"], "pose": [20, 0]}]
    async def receive_text():
        if not replies:
            raise EOFError()
        return json.dumps({**s.msg, **replies.pop(0)})
    with pytest.raises(EOFError):
        asyncio.run(sampler.receive(SimpleNamespace(receive_text=receive_text)))
    assert len(s.read()["cells"]) == 1 and s.read()["cells"][0]["x"] == -.25


def test_sensor_websocket_and_pi_http_endpoint_share_only_live_observations(tmp_path, monkeypatch):
    pytest.importorskip("httpx")
    from fastapi.testclient import TestClient
    from scripts import lidar_service as lidar
    bridge = SimpleNamespace(controller="wsl", robot_id="pi")
    core = SimpleNamespace(mqtt_bridge=bridge, external_slam_consumers=0, is_running=True,
                           _lock=threading.Lock(), internal_slam_enabled=lambda: False,
                           get_latest_scans=lambda: [], last_scan_time=None)
    recorder = heat.WifiHeatmap(tmp_path / "test.sqlite3")
    monkeypatch.setattr(lidar, "slam_core", core)
    monkeypatch.setattr(lidar, "wifi_heatmap", recorder)
    monkeypatch.setattr(heat, "iw", lambda *args: "Connected to AA:BB:CC:DD:EE:01\n SSID: Campus\n signal: -68 dBm")
    client = TestClient(lidar.app)
    path = "/api/v1/system/wifi_heatmap?map_id=lab&version=&ssid=Campus"
    assert client.get(path).json()["collector"] == "bridge"
    with client.websocket_connect("/api/v1/map/ws?consumer=ros2&wifi_pose=1") as ws:
        assert ws.receive_json()["type"] == "ros2_sensor_frame"
        probe = ws.receive_json()
        assert probe["type"] == "wifi_pose_request" and recorder.collector() == "pose"
        ws.send_json(dict(type="wifi_pose", id=probe["id"], map="lab", pose=[.1, .3]))
        deadline = time.monotonic() + 2
        while recorder.collector() != "measuring" and time.monotonic() < deadline:
            time.sleep(.01)
        assert recorder.collector() == "measuring"
    fetched = client.get(path).json()
    assert fetched["networks"] == ["Campus"] and fetched["cells"][0]["dbm"] == -68


def test_bridge_requires_fresh_localization_and_matching_map(monkeypatch):
    # Exercise the callback without ROS installed on the test host.
    tree = ast.parse((ROOT / "ros2_configs/lidar_ws_to_ros2.py").read_text(encoding="utf-8"))
    methods = [node for node in ast.walk(tree) if isinstance(node, ast.FunctionDef)
               and node.name in ("on_localization_state", "wifi_pose_reply")]
    scope = dict(json=json, os=os, time=SimpleNamespace(monotonic=lambda: 3), String=str)
    exec(compile(ast.Module(body=methods, type_ignores=[]), "<bridge>", "exec"), scope)
    monkeypatch.setenv("HCROBOT_MAP_NAME", "lab")
    monkeypatch.setenv("HCROBOT_MAP_VERSION", "a")
    node = SimpleNamespace(follow_path_active=False, _brake_if_unlocalized=lambda now: None)
    state = dict(state="LOCALIZED", motion_allowed=True, map="lab", pose=[1, 2, 0])
    def reply(**kw):
        scope["on_localization_state"](node, SimpleNamespace(data=json.dumps({**state, **kw})))
        return scope["wifi_pose_reply"](node.wifi_pose, 8, 3.2)
    assert reply() == dict(type="wifi_pose", map="lab", pose=[1, 2], version="a", id=8)
    assert scope["wifi_pose_reply"](node.wifi_pose, 8, 4) is None
    assert reply(state="LOST") is None
    assert reply(relocalizing=True) is None
    assert reply(motion_allowed=False) is None
    assert reply(map="other") is None
