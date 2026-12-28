import json
from pathlib import Path
import sys
import time
from types import SimpleNamespace as NS
from unittest.mock import Mock

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import wifi_adapter as radio, wifi_watchdog as wd
from scripts import wifi_roaming
from mqtt_bridge import PiMQTTBridge


def card(name, kind, metric=None, connected=True):
    return dict(interface=name, kind=kind, metric=metric, connected=connected)


@pytest.fixture
def files(tmp_path, monkeypatch):
    monkeypatch.setattr(radio, "PREFERENCE", tmp_path / "saved.json")
    monkeypatch.setattr(radio, "WATCH", tmp_path / "watch.json")
    radio.write_json(radio.WATCH, {"ts": time.time(), "changed_at": 0, "state": "active", "interface": "wlan0"})


def test_detect_bus_even_with_reversed_names_and_skip_hotspot(tmp_path, monkeypatch):
    root = tmp_path / "net"
    for name in ("wlan0", "wlxabcdef", "ap0", "eth0"):
        p = root / name
        (p / "device").mkdir(parents=True)
        if name != "eth0":
            (p / "phy80211").mkdir()
        (p / "operstate").write_text("up")
    # Emulate sysfs without requiring the ability to create links on Windows.
    original = Path.resolve
    def resolve(path, **kwargs):
        if path.name == "subsystem":
            return Path("usb" if path.parents[1].name == "wlan0" else "sdio")
        return original(path, **kwargs)
    monkeypatch.setattr(Path, "resolve", resolve)
    monkeypatch.setattr(radio, "_stations", lambda *_: {"ap0": "AP"})
    route = tmp_path / "routes"
    route.write_text("Iface Destination Gateway Flags RefCnt Use Metric Mask\n"
                     "wlan0 00000000 AA 0003 0 0 601 00000000\nwlxabcdef 00000000 AA 0003 0 0 600 00000000\n")
    cards = radio.inventory(root, route)
    assert len(cards) == 2
    current, target = radio.choose(cards, "auto")
    assert current == card("wlxabcdef", "onboard", 600)
    assert target == card("wlan0", "usb", 601)
    assert radio.choose(cards, "auto", "missing")[0] is None
    assert radio.choose([current], "usb") == (current, None)
    assert radio.choose([target, current], "onboard") == (current, current)
    assert radio.choose([], "auto") == (None, None)


def test_adapter_command_must_be_live_addressed_and_persisted(files, monkeypatch):
    monkeypatch.setattr(radio, "inventory", lambda: [card("wlan0", "usb", 600)])
    cmd = dict(action="set_wifi_adapter", robot_id="pi", cmd_id="a", payload={"mode": "usb"}, ts=time.time())
    bridge = PiMQTTBridge(safety=Mock(), robot_id="pi")
    bridge._publish_ack = Mock()
    def deliver(message, retained):
        bridge._on_message(None, None, NS(topic=bridge.topic("cmd/system"), retain=retained,
                                         payload=json.dumps(message).encode()))
    deliver(cmd, True)
    deliver({**cmd, "robot_id": "other"}, False)
    assert bridge._adapter_requests.empty()
    deliver(cmd, False)
    assert not radio.PREFERENCE.exists()
    assert radio.save_preference(bridge._adapter_requests.get_nowait()) == (True, "wifi_adapter:usb")
    assert radio.preference() == ("usb", cmd["ts"])
    assert radio.save_preference(cmd)[0]
    assert not radio.save_preference({**cmd, "ts": cmd["ts"] - 1})[0]
    for mode in ("wlan0", "onboard", "garbage"):
        assert not radio.save_preference({**cmd, "ts": time.time() + .1, "payload": {"mode": mode}})[0]
    radio.write_json(radio.WATCH, {"ts": time.time()-60})
    assert not radio.snapshot()["controllable"]
    assert not radio.save_preference({**cmd, "ts": time.time() + .2, "payload": {"mode": "auto"}})[0]


@pytest.fixture
def manager(files, monkeypatch):
    s = NS(now=100., idle=True, manual=False, ok=True, moves=[], mode="auto",
           onboard=card("wlan0", "onboard", 600), usb=card("wlx55", "usb", 601))
    s.cards = [s.onboard, s.usb]
    monkeypatch.setattr(radio, "inventory", lambda: list(map(dict, s.cards)))
    monkeypatch.setattr(radio, "preference", lambda: (s.mode, 1))
    monkeypatch.setattr(wd, "time", NS(time=time.time, monotonic=lambda: s.now, sleep=lambda sec: None))
    monkeypatch.setattr(wd, "robot_idle", lambda: s.idle)
    monkeypatch.setattr(wd, "is_manual_switch_active", lambda: s.manual)
    monkeypatch.setattr(wd, "read_bssid", lambda _: "aa:bb:cc:dd:ee:ff")
    monkeypatch.setattr(wifi_roaming, "link", lambda _: ("Lab", "aa:bb:cc:dd:ee:ff", -60))
    monkeypatch.setattr(wd, "has_internet", lambda **kw: s.ok)
    monkeypatch.setattr(wd, "service_checks", lambda: {"backend": True, "pi_mqtt": True})
    monkeypatch.setattr(wd, "get_wifi_device_state", lambda _, iface: (iface, "connected" if s.usb["connected"] else "disconnected", None))
    def nmcli(args, **kwargs):
        s.moves.append(args)
        assert args[:4] == ["device", "modify", "wlx55", "ipv4.route-metric"]
        s.usb["metric"] = int(args[-1])
        return NS(returncode=0)
    monkeypatch.setattr(wd, "run_nmcli", nmcli)
    s.manager = wd.AdapterManager()
    def tick(dt=0):
        s.now += dt
        return s.manager.tick()
    s.tick = tick
    return s


def test_prefers_confirmed_usb_and_falls_back_immediately_if_removed(manager):
    s = manager
    assert s.tick() == "pending" and s.tick(3) == "pending"
    assert not s.moves and radio.current_interface() == "wlan0"
    assert s.tick(3) == "active" and radio.current_interface() == "wlx55"
    assert len(s.moves) == 1 and s.moves[0][-1] == "599"
    s.cards.remove(s.usb)
    assert radio.current_interface() == "wlan0" and s.tick() == "active"
    assert len(s.moves) == 1


def test_auto_does_not_promote_a_weak_usb_link(manager, monkeypatch):
    monkeypatch.setattr(wifi_roaming, "link", lambda _: ("Lab", "aa:bb:cc:dd:ee:ff", -80))
    assert manager.tick() == "pending" and manager.tick(6) == "fallback"
    assert not manager.moves


def test_auto_does_not_move_live_profile_to_unconnected_card(manager):
    s = manager
    s.usb.update(connected=False, metric=None)
    assert s.tick() == "active" and s.tick(10) == "active"
    assert not s.moves and radio.current_interface() == "wlan0"


def test_no_changes_when_busy_or_manual_and_recheck_before_writing(manager, monkeypatch):
    s = manager
    assert s.tick() == "pending"
    s.idle = False
    assert s.tick(8) == "deferred"
    s.idle, s.manual = True, True
    assert s.tick(9) == "deferred"
    s.manual = False
    assert s.tick(8) == "pending"
    monkeypatch.setattr(wd, "robot_idle", Mock(side_effect=[True, False]))
    assert s.tick(8) == "deferred" and not s.moves


def test_service_failure_restores_metric_and_backs_off(manager, monkeypatch):
    s = manager
    monkeypatch.setattr(wd, "service_checks", lambda: {"backend": False, "pi_mqtt": True})
    assert s.tick() == "pending" and s.tick(6) == "restored"
    assert [c[-1] for c in s.moves] == ["599", "601"]
    assert radio.current_interface() == "wlan0"
    assert s.tick(60) == "restored" and len(s.moves) == 2


def test_explicit_move_reuses_same_saved_network_after_idle(manager, monkeypatch):
    s = manager
    s.mode = "usb"
    s.usb.update(connected=False, metric=None)
    monkeypatch.setattr(wd, "list_saved_wifi_profiles", lambda _: [dict(device="wlan0", uuid="lab", ssid="Lab")])
    monkeypatch.setattr(wd, "scan_nearby_ssids", lambda _, name: {"Lab": 70} if name == "wlx55" else {})
    def move(args, **kw):
        assert args[-4:] == ["uuid", "lab", "ifname", "wlx55"]
        s.usb.update(connected=True, metric=600)
        s.onboard.update(connected=False, metric=None)
        return NS(returncode=0)
    monkeypatch.setattr(wd, "run_nmcli", move)
    assert s.tick() == "pending" and s.tick(6) == "active"
    assert radio.current_interface() == "wlx55"


def test_watchdog_selects_right_radio_when_two_wifi_devices():
    nmcli = Mock(return_value=NS(returncode=0, stdout="wlan0:wifi:connected:lab\nwlx55:wifi:connected:other"))
    assert wd.get_wifi_device_state(nmcli, "wlx55") == ("wlx55", "connected", "other")
    nmcli.return_value.stdout = "Campus:80"
    assert wd.scan_nearby_ssids(nmcli, "wlx55") == {"Campus": 80}
    assert nmcli.call_args.args[0][-4:] == ["ifname", "wlx55", "--rescan", "yes"]
