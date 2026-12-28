import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import wifi_roaming as wifi
from scripts import pi_network_status as network

OLD = "aa:bb:cc:dd:ee:01"
NEW = "aa:bb:cc:dd:ee:02"
CURRENT = ("FPTU_Students", OLD, -81)
BETTER = ("FPTU_Students", NEW, -60)
UUID = "12345678-abcd-1234-9876-ff0011223344"
NETWORKS = "\n".join([ap.replace(":", r"\:") + ":FPTU_Students:WPA2" for ap in (OLD, NEW)])
SCAN = f"BSS {NEW}(on wlan0)\n\tlast seen: 40 ms ago\n\tsignal: -60.00 dBm\n"


def test_only_same_network_security_fresh_and_significant_gain():
    assert wifi.choose_ap(CURRENT, NETWORKS, SCAN) == NEW
    assert wifi.choose_ap(CURRENT, NETWORKS, SCAN.replace("-60", "-69")) == NEW
    assert wifi.choose_ap(CURRENT, NETWORKS, SCAN.replace("-60", "-70")) is None
    assert wifi.choose_ap(CURRENT, NETWORKS, SCAN.replace("40 ms", "20000 ms")) is None
    assert wifi.choose_ap(CURRENT, NETWORKS.replace("WPA2", "WPA3", 1), SCAN) is None
    assert wifi.choose_ap(CURRENT, NETWORKS.replace("FPTU_Students", "Guest", 1), SCAN) is None
    assert wifi.choose_ap(("FPTU_Students", OLD, -69), NETWORKS, SCAN.replace("-60", "-50")) is None


@pytest.fixture
def setup(monkeypatch, tmp_path):
    state = SimpleNamespace(now=0, current=CURRENT, manual=False, idle=True, internet=True, commands=[], pin="")
    def nmcli(args, **kwargs):
        state.commands.append(args)
        if "up" in args:
            state.current = BETTER if args[-1] == NEW else CURRENT
            output = ""
        elif "GENERAL.CON-UUID" in args:
            output = UUID
        elif "802-11-wireless.bssid" in args:
            output = state.pin
        else:
            output = NETWORKS
        return SimpleNamespace(returncode=0, stdout=output)
    monkeypatch.setattr(wifi, "time", SimpleNamespace(monotonic=lambda: state.now, time=lambda: state.now, sleep=lambda t: None))
    monkeypatch.setattr(wifi, "link", lambda iface: state.current)
    monkeypatch.setattr(wifi, "iw", lambda *a: SCAN)
    monkeypatch.setattr(wifi, "has_internet", lambda: state.internet)
    monkeypatch.setattr(wifi, "service_checks", lambda: {"backend": None, "pi_mqtt": True})
    monkeypatch.setattr(wifi, "is_manual_switch_active", lambda: state.manual)
    monkeypatch.setattr(wifi, "robot_idle", lambda: state.idle)
    monkeypatch.setattr(wifi, "run_nmcli", nmcli)
    monkeypatch.setattr(wifi, "gateway_sample", lambda iface: (None, None, None))
    state.interface = "wlan0"
    monkeypatch.setattr(wifi, "current_interface", lambda: state.interface)
    state.monitor = wifi.RoamingMonitor(True, path=tmp_path / "link.json")
    def tick(now):
        state.now = now
        state.monitor.tick()
        return json.loads(state.monitor.path.read_text())
    state.tick = tick
    state.switches = lambda: [c for c in state.commands if "up" in c]
    return state


def test_new_radio_on_same_bssid_does_not_inherit_old_limits(setup):
    setup.tick(0)
    assert setup.tick(2)["limited"]
    setup.interface = "wlx0123456789ab"
    state = setup.tick(9)
    assert state["interface"] == setup.interface and not state["limited"]
    assert not setup.switches()
    setup.tick(18)
    assert setup.switches()[0][-3] == setup.interface


def test_wait_then_roam_with_existing_uuid_and_cooldown(setup):
    assert not setup.tick(0)["limited"]
    assert setup.tick(2)["limited"]
    setup.tick(7)
    assert not setup.commands
    assert setup.tick(8)["last_roam"] == "roamed"
    assert setup.switches() == [["--wait", "10", "connection", "up", "uuid", UUID, "ifname", "wlan0", "ap", NEW]]
    setup.current = CURRENT
    assert setup.tick(10)["roaming"] == "cooldown"
    setup.tick(20)
    assert len(setup.switches()) == 1
    assert all("modify" not in cmd for cmd in setup.commands)


def test_rolls_back_unusable_ap_and_checks_result(setup):
    setup.internet = False
    setup.tick(0)
    status = setup.tick(8)
    assert status["last_roam"] == "restored"
    assert [c[-1] for c in setup.switches()] == [NEW, OLD]


@pytest.mark.parametrize("backend,mqtt", [(True, False), (False, True)])
def test_roam_rejects_service_loss(setup, monkeypatch, backend, mqtt):
    monkeypatch.setattr(wifi, "service_checks", lambda: {"backend": backend, "pi_mqtt": mqtt})
    setup.tick(0)
    assert setup.tick(8)["last_roam"] == "restored"
    assert [c[-1] for c in setup.switches()] == [NEW, OLD]


def test_new_access_point_resets_link_limit_and_outcome(setup):
    setup.tick(0)
    assert setup.tick(2)["limited"]
    setup.current = BETTER
    status = setup.tick(4)
    assert status["bssid"] == NEW and not status["limited"] and status["last_roam"] is None


@pytest.mark.parametrize("reason", ["manual", "moving", "pinned", "disabled", "no_signal", "recovered"])
def test_do_not_force_a_switch(setup, reason):
    setup.tick(0)
    if reason == "manual":
        setup.manual = True
    if reason == "moving":
        setup.idle = False
    if reason == "pinned":
        setup.pin = OLD
    if reason == "disabled":
        setup.monitor.enabled = False
    if reason == "no_signal":
        setup.current = None
    if reason == "recovered":
        setup.current = BETTER
    setup.tick(10)
    assert not setup.switches()


def test_motion_after_rescan_blocks_activation(setup, monkeypatch):
    setup.tick(0)
    def scan(*args):
        setup.idle = False
        return SCAN
    monkeypatch.setattr(wifi, "iw", scan)
    assert setup.tick(8)["roaming"] == "deferred"
    assert not setup.switches()


def test_adaptation_debounces_loss_and_latency_and_ignores_blocked_ping():
    q = wifi.LinkQuality()
    assert not any(q.update(-60, False, None) for _ in range(12))
    q = wifi.LinkQuality()
    for _ in range(5):
        assert not q.update(-55, True, 5)
    assert not q.update(-55, False, None)
    assert q.update(-55, True, 5)
    for _ in range(14):
        q.update(-65, True, 8)
    assert not q.limited
    assert not q.update(-65, True, 260)
    assert q.update(-65, True, 260)
    assert q.update(-65, True, 5)
    assert q.update(-65, True, 5)
    assert not q.update(-65, True, 5)


def test_local_status_is_bounded_and_stale_samples_are_ignored(setup, monkeypatch):
    setup.tick(0)
    setup.tick(2)
    monkeypatch.setattr(network, "time", SimpleNamespace(time=lambda: 4))
    assert network.local_link_status(setup.monitor.path)["limited"]
    monkeypatch.setattr(network, "time", SimpleNamespace(time=lambda: 40))
    assert network.local_link_status(setup.monitor.path) == {}


def test_local_wifi_limit_and_mqtt_are_independent(monkeypatch):
    from scripts.camera_stream import CameraBroadcaster
    camera = CameraBroadcaster()
    camera._link_client = SimpleNamespace(video_limited=False)
    camera._wifi_limited = network.BandwidthLimit()
    clock = SimpleNamespace(now=1)
    monkeypatch.setattr(network, "time", SimpleNamespace(monotonic=lambda: clock.now))
    monkeypatch.setattr(network, "local_link_status", lambda: {"limited": True})
    assert camera.stream_fps == 8 and camera.stream_quality == 50
    assert camera.stream_delay(False, 1) == 0
    monkeypatch.setattr(network, "local_link_status", lambda: {})
    clock.now += 2
    assert camera.stream_fps == 15
    camera._link_client.video_limited = True
    assert camera.stream_fps == 8


def test_roam_requires_positive_idle_report(monkeypatch):
    from scripts import lidar_service as lidar
    core = SimpleNamespace(pi_motor=SimpleNamespace(motion="stop"), safety=SimpleNamespace(motion="stop"),
                           mqtt_bridge=SimpleNamespace(_owner=None), is_exploring=False, is_navigating=False,
                           is_workflow_running=False, _motion_thread=None)
    monkeypatch.setattr(lidar, "slam_core", core)
    assert asyncio.run(lidar.roaming_ready())["ready"]
    core.mqtt_bridge._last_intent = lidar.time.monotonic()
    assert not asyncio.run(lidar.roaming_ready())["ready"]
    core.mqtt_bridge._last_intent -= 6
    assert asyncio.run(lidar.roaming_ready())["ready"]
    core.pi_motor.motion = "drive"
    assert not asyncio.run(lidar.roaming_ready())["ready"]
    core.pi_motor = None
    assert not asyncio.run(lidar.roaming_ready())["ready"]


@pytest.mark.parametrize("limited,delay", [(False, 1), (True, 4)])
def test_admin_summary_never_requests_scans(monkeypatch, limited, delay):
    from scripts import lidar_service as lidar
    sent = []
    class Socket:
        query_params = {"consumer": "admin-summary"}
        async def accept(self):
            pass
        async def send_json(self, payload):
            sent.append(payload)
    async def finish(seconds):
        assert seconds == delay
        raise lidar.WebSocketDisconnect()
    monkeypatch.setattr(lidar, "asyncio", SimpleNamespace(sleep=finish))
    monkeypatch.setattr(lidar, "slam_core", SimpleNamespace(is_running=True, port="usb"))
    monkeypatch.setattr(lidar, "pi_battery_estimator", SimpleNamespace(snapshot=lambda: {"percent": 85.5}))
    monkeypatch.setattr(lidar, "bandwidth_limited", lambda: limited)
    asyncio.run(lidar.map_ws_endpoint(Socket()))
    assert sent == [{"battery": 86, "hardware_info": {"port": "usb"}}]
