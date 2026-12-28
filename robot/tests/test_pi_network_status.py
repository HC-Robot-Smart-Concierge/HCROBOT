from datetime import datetime, timezone
import json
from pathlib import Path
from types import SimpleNamespace
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import pi_network_status as network


@pytest.fixture
def monitor(tmp_path, monkeypatch):
    clock = SimpleNamespace(now=100.0)
    monkeypatch.setattr(network, "time", SimpleNamespace(monotonic=lambda: clock.now, time=lambda: clock.now))
    monkeypatch.setattr(network, "WATCHDOG_STATUS_FILE", tmp_path / "watchdog")
    monkeypatch.setattr(network, "MANUAL_SWITCH_STATUS_FILE", tmp_path / "manual")
    monkeypatch.setattr(network, "has_internet", lambda **kwargs: False)
    wifi = dict(ssid="FPTU_Students", bssid="aa:01:02:03:04:05", connected=True, interface="wlan0")
    monitor = network.NetworkStatus()
    return clock, wifi, lambda: monitor.snapshot(lambda: wifi)


def test_reuses_one_sample_and_resets_loss_on_ap_change_and_time_gap(monkeypatch, monitor):
    clock, wifi, read = monitor
    replies = iter([True, False, True, True, True])
    monkeypatch.setattr(network, "gateway_sample", lambda iface: ("192.168.1.1", next(replies), None))
    assert read()["gateway_samples"] == 1
    assert read()["gateway_samples"] == 1
    clock.now += 5
    assert read()["packet_loss_percent"] is None
    clock.now += 5
    assert read()["packet_loss_percent"] == 33.3
    clock.now += 5
    wifi["bssid"] = "aa:01:02:03:04:06"
    assert read()["gateway_samples"] == 1
    clock.now += 30
    assert read()["gateway_samples"] == 1


def test_no_reply_or_absent_wifi_does_not_invent_packet_loss(monkeypatch, monitor):
    clock, wifi, read = monitor
    monkeypatch.setattr(network, "gateway_sample", lambda iface: ("192.168.1.1", False, None))
    for _ in range(15):
        clock.now += 5
        assert read()["packet_loss_percent"] is None
    assert read()["gateway_samples"] == 12
    clock.now += 5
    wifi.update(connected=False, bssid=None, ssid=None)
    assert read()["gateway_samples"] == 0
    assert read()["bssid"] is None


def test_ignore_stale_status_and_distinguish_manual_switch(monkeypatch, monitor):
    clock, _, read = monitor
    monkeypatch.setattr(network, "gateway_sample", lambda iface: (None, None, None))
    stamp = datetime.fromtimestamp(clock.now, timezone.utc).isoformat()
    network.WATCHDOG_STATUS_FILE.write_text(json.dumps(dict(state="online", internet=True, interface="wlan0",
                                                           bssid="aa:01:02:03:04:05", updated_at=stamp)))
    assert read()["internet"] is True
    clock.now += 5
    network.MANUAL_SWITCH_STATUS_FILE.write_text(json.dumps(dict(state="switching", updated_at=stamp)))
    assert read()["switching"] and read()["internet"] is None
    clock.now += 65
    assert not read()["switching"] and read()["internet"] is False


@pytest.mark.parametrize("code, expected, delay", [(0, True, 7.53), (1, False, None), (2, None, None)])
def test_probe_uses_wifi_gateway_and_distinguishes_tool_errors(monkeypatch, code, expected, delay):
    def run(args, **kw):
        assert "wlan0" in args and kw["timeout"] < 2
        if args[0] == "ip":
            return SimpleNamespace(stdout="default via 10.1.0.1 dev wlan0 metric 600")
        assert args[0] == "ping" and args[-1] == "10.1.0.1"
        return SimpleNamespace(returncode=code, stdout="64 bytes time=7.53 ms")
    monkeypatch.setattr(network.subprocess, "run", run)
    assert network.gateway_sample("wlan0") == ("10.1.0.1", expected, delay)


def test_iw_access_point_is_exposed_without_changing_radio(monkeypatch):
    from scripts import lidar_service
    monkeypatch.setattr(lidar_service, "wifi_adapter_status", lambda: {"interface": "wlx123"})
    def run(args, **kwargs):
        assert args == ["iw", "dev", "wlx123", "link"]
        return SimpleNamespace(returncode=0, stdout=(
            "Connected to AA:00:11:22:33:44 (on wlan0)\n SSID: FPTU_Students\n"
            " signal: -64 dBm\n tx bitrate: 130.0 MBit/s\n"
        ))
    monkeypatch.setattr(network.subprocess, "run", run)
    monkeypatch.setattr(network, "gateway_sample", lambda iface: (None, None, None))
    monkeypatch.setattr(network, "has_internet", lambda **kw: False)
    monkeypatch.setattr(lidar_service, "network_status", network.NetworkStatus())
    status = lidar_service.get_pi_network_status()
    assert status["bssid"] == "aa:00:11:22:33:44"
    assert status["ssid"] == "FPTU_Students"


def test_nmcli_fallback_accepts_escaped_ssid_and_access_point(monkeypatch):
    from scripts import lidar_service
    monkeypatch.setattr(lidar_service, "wifi_adapter_status", lambda: {"interface": "wlan1"})
    def run(args, **kwargs):
        if args[0] == "iw":
            raise FileNotFoundError()
        assert args[0] == "nmcli" and args[-4:] == ["ifname", "wlan1", "--rescan", "no"]
        return SimpleNamespace(returncode=0, stdout=r"yes:My\:Lab:65:72 Mbit/s:AA\:00\:11\:22\:33\:44")
    monkeypatch.setattr(network.subprocess, "run", run)
    sample = lidar_service._read_pi_wifi_status()
    assert sample["ssid"] == "My:Lab" and sample["signal_percent"] == 65
    assert sample["bssid"] == "aa:00:11:22:33:44"


def test_known_gateway_can_report_a_full_window_of_dropped_packets(monkeypatch, monitor):
    clock, _, read = monitor
    replies = iter([True] + [False] * 12)
    monkeypatch.setattr(network, "gateway_sample", lambda iface: ("192.168.1.1", next(replies), None))
    for _ in range(13):
        clock.now += 5
        status = read()
    assert status["packet_loss_percent"] == 100


def test_same_ssid_new_bssid_invalidates_cached_link_and_services(monkeypatch, monitor):
    clock, wifi, read = monitor
    old = wifi["bssid"].upper()
    stamp = datetime.fromtimestamp(clock.now, timezone.utc).isoformat()
    monkeypatch.setattr(network, "gateway_sample", lambda iface: ("192.168.1.1", True, 10))
    monkeypatch.setattr(network, "local_link_status",
                        lambda: dict(interface="wlan0", bssid=old, limited=True, last_roam="restored", smart_roaming=True))
    network.WATCHDOG_STATUS_FILE.write_text(json.dumps(dict(interface="wlan0", updated_at=stamp, bssid=old, internet=True,
                                                          backend=True, pi_mqtt=False)))
    assert read()["limited"] and read()["backend"] and not read()["pi_mqtt"]
    clock.now += 1
    wifi["bssid"] = "aa:01:02:03:04:06"
    status = read()
    assert status["bssid"] == wifi["bssid"] and status["internet"] is False
    assert all(status[k] is None for k in ("limited", "last_roam", "backend", "pi_mqtt", "smart_roaming"))


def test_same_bssid_on_new_radio_never_reuses_old_measurements(monkeypatch, monitor):
    clock, wifi, read = monitor
    monkeypatch.setattr(network, "gateway_sample", lambda iface: (None, True, 5 if iface == "wlan0" else 20))
    monkeypatch.setattr(network, "local_link_status", lambda: dict(
        interface="wlan0", bssid=wifi["bssid"], limited=True, smart_roaming=True))
    assert read()["limited"] and read()["gateway_rtt_ms"] == 5
    wifi["interface"] = "wlx55"
    clock.now += 1
    status = read()
    assert status["interface"] == "wlx55" and status["gateway_rtt_ms"] == 20
    assert status["limited"] is None and status["gateway_samples"] == 1
