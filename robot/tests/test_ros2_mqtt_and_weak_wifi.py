"""Unit tests for ROS 2 MQTT motion command transport and weak-Wi-Fi resilience."""

import json
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ros2_configs"))

from localization_logic import LOCALIZED, LOST, LocalizationStateMachine, ScanMatch
from localization_support import has_fresh_encoder_sample
from ros2_mqtt_cmd import Ros2MqttMotionClient, build_motion_payload
from workflow_navigation_logic import (
    MAX_ENCODER_AGE_SEC,
    WORKFLOW_READINESS_GRACE_SEC,
    ReadinessDebouncer,
    readiness_reason,
)


def test_build_motion_payload_formats_drive_and_clamps_speed():
    payload = build_motion_payload("Drive:42:42", speed=150, cmd_id="abc123", ts=1000.1234)
    assert payload == {
        "cmd_id": "abc123",
        "command": "drive:42:42",
        "ts": 1000.1234,
        "speed": 100,
    }
    # Do not collapse two commands into one timestamp during a burst after a network stall.
    low = build_motion_payload("stop", speed=5, cmd_id="stop1", ts=1000.12345)
    assert low["ts"] > payload["ts"]
    assert low["speed"] == 20
    assert low["command"] == "stop"


def test_ros2_mqtt_client_publishes_when_connected_and_falls_back_when_offline():
    published = []

    class FakePahoClient:
        def publish(self, topic, body, qos=0, retain=False):
            published.append((topic, json.loads(body), qos, retain))
            return SimpleNamespace(rc=0)

    client = Ros2MqttMotionClient(
        broker_host="100.93.152.7",
        broker_port=1883,
        topic_prefix="hcrobot",
        robot_id="hc_pi5_01",
    )
    # Disconnected -> returns False so bridge falls back to UDP 9999
    assert client.publish_command("drive:35:35", qos=1) is False

    # Simulate paho v1 connect callback (flags, rc=0)
    client._client = FakePahoClient()
    client._on_connect(client._client, None, {}, 0)
    assert client.connected is True

    assert client.publish_command("drive:35:35", qos=1) is True
    assert len(published) == 1
    topic, body, qos, retain = published[0]
    assert topic == "hcrobot/hc_pi5_01/cmd/motion"
    assert body["command"] == "drive:35:35"
    assert qos == 1
    assert retain is False

    # Disconnect -> triggers UDP fallback again
    client._on_disconnect(client._client, None, 1)
    assert client.connected is False
    assert client.publish_command("stop", qos=1) is False


def test_weak_wifi_encoder_freshness_and_roaming_grace():
    assert MAX_ENCODER_AGE_SEC >= 1.5
    assert WORKFLOW_READINESS_GRACE_SEC >= 6.0

    frame = {
        "encoders": {"m1": {"ticks": 10}, "m2": {"ticks": 10}, "m3": {"ticks": 10}, "m4": {"ticks": 10}},
        "encoder_sequence": 42,
        "encoder_received_at": 100.0,
        "encoder_age_sec": 0.9,
    }
    assert has_fresh_encoder_sample(frame, max_age=1.5) is True
    assert has_fresh_encoder_sample({**frame, "encoder_age_sec": 2.0}, max_age=1.5) is False

    now = 100.0
    loc = {"map": "MAP_MAIN", "state": "LOCALIZED"}
    health_ok_lag = {
        "pi_ws_connected": True,
        "lidar_live": True,
        "encoder_valid": True,
        "last_encoder_age_sec": 1.2,
    }
    assert readiness_reason(loc, now - 0.5, health_ok_lag, now - 0.5, "MAP_MAIN", now) is None

    health_stale = {**health_ok_lag, "last_encoder_age_sec": 2.0}
    reason = readiness_reason(loc, now - 0.5, health_stale, now - 0.5, "MAP_MAIN", now)
    assert reason == "Dữ liệu encoder đã cũ."

    # 4.0s WPA2-Enterprise AP roam blip must NOT abort workflow (grace is 6.0s)
    debouncer = ReadinessDebouncer(grace_sec=WORKFLOW_READINESS_GRACE_SEC)
    assert debouncer.update(reason, 10.0) is None
    assert debouncer.update(reason, 14.0) is None
    # Wave recovers -> debouncer resets
    assert debouncer.update(None, 14.5) is None
    # Sustained outage >= 6.0s -> aborts cleanly
    assert debouncer.update(reason, 20.0) is None
    assert debouncer.update(reason, 26.0) == reason


def test_localization_state_machine_survives_roaming_blackout_under_6s():
    sm = LocalizationStateMachine(confirm_sec=0.5, lost_sec=6.0)
    sm.state = LOCALIZED
    good_match = ScanMatch(score=0.80, weak_sector=0.65, beams=120)

    # 3.5s AP roaming blackout (inputs_ok=False) must NOT flip to LOST
    assert sm.update(10.0, False, "Chua nhan LiDAR", None, 0.08, 0.05) is False
    assert sm.update(13.5, False, "Chua nhan LiDAR", None, 0.08, 0.05) is False
    assert sm.state == LOCALIZED

    # Signal returns -> bad timer resets
    assert sm.update(14.0, True, "", good_match, 0.08, 0.05) is False
    assert sm.state == LOCALIZED

    # Sustained >= 6.0s loss -> transitions cleanly to LOST
    assert sm.update(20.0, False, "Chua nhan LiDAR", None, 0.08, 0.05) is False
    assert sm.update(26.1, False, "Chua nhan LiDAR", None, 0.08, 0.05) is True
    assert sm.state == LOST


def test_auto_explore_uses_slower_turn_while_manual_mapping_keeps_original_speed():
    import yaml
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from test_encoder_guard import bridge_method

    turn_pwm = bridge_method("_turn_command_pwm")
    gate = bridge_method("_gate_turn_pulse")

    # Manual mapping (EXPLORE=0): keeps original fast teleop turn PWM (38%) & pulse (0.20s / 0.50s)
    manual_node = SimpleNamespace(
        robot_mode="MAPPING",
        auto_explore_mode=False,
        manual_active_until=0,
        teleop_pwm_turn=38,
        nav_turn_pwm=34,
        turn_pulse_on_sec=0.20,
        turn_pulse_off_sec=0.50,
        nav_turn_pulse_on_sec=0.14,
        nav_turn_pulse_off_sec=0.85,
        _turn_pulse_started=None,
    )
    assert turn_pwm(manual_node, 1.0) == 38
    assert gate(manual_node, "left", 1.0) == "left"
    assert gate(manual_node, "left", 1.18) == "left"
    assert gate(manual_node, "left", 1.21) == "stop"

    # Auto explore (EXPLORE=1): uses slower PWM (34%) & shorter pulse (0.14s on / 0.85s off)
    explore_node = SimpleNamespace(**{**manual_node.__dict__, "auto_explore_mode": True, "_turn_pulse_started": None})
    assert turn_pwm(explore_node, 1.0) == 34
    assert gate(explore_node, "left", 1.0) == "left"
    assert gate(explore_node, "left", 1.15) == "stop"
    assert gate(explore_node, "left", 1.90) == "stop"
    assert gate(explore_node, "left", 2.00) == "left"

    # Manual override during EXPLORE=1 immediately restores manual teleop speed (38%)
    explore_node.manual_active_until = 5.0
    assert turn_pwm(explore_node, 2.5) == 38

    # Verify mapping_filter_overrides.yaml enforces slower linear (30% PWM ~0.105 m/s) & angular velocity for slam:=true
    overrides_path = Path(__file__).resolve().parents[1] / "ros2_configs" / "nav2" / "mapping_filter_overrides.yaml"
    overrides = yaml.safe_load(overrides_path.read_text(encoding="utf-8"))
    follow = overrides["controller_server"]["ros__parameters"]["FollowPath"]
    assert follow["max_vel_x"] <= 0.11
    assert follow["max_speed_xy"] <= 0.11
    assert follow["rotate_to_heading_angular_vel"] <= 0.4
    assert follow["max_vel_theta"] <= 0.4
    assert overrides["controller_server"]["ros__parameters"]["progress_checker"]["movement_time_allowance"] >= 12.0

    # Verify straight-drive mapping caps linear & curved PWM strictly at 30% (matching manual teleop)
    from diff_drive import StraightDriveConfig, twist_to_straight_command

    cfg = StraightDriveConfig(track_m=0.297, mps_per_pct=0.0035, min_pwm=28, max_pwm=30)
    assert twist_to_straight_command(0.105, 0.0, cfg) == ("drive", 30, 30)
    assert twist_to_straight_command(0.10, 0.25, cfg) == ("drive", 28, 30)
    assert twist_to_straight_command(-0.105, 0.0, cfg) == ("drive", -30, -30)


def test_slam_toolbox_params_prevent_false_corridor_jumps():
    import math
    import yaml

    slam_path = Path(__file__).resolve().parents[1] / "ros2_configs" / "slam_toolbox_params.yaml"
    params = yaml.safe_load(slam_path.read_text(encoding="utf-8"))["slam_toolbox"]["ros__parameters"]
    assert params["restamp_tf"] is True
    assert params["use_response_expansion"] is False
    assert params["link_match_minimum_response_fine"] >= 0.4
    assert params["loop_match_minimum_response_fine"] >= 0.6
    assert params["correlation_search_space_dimension"] <= 0.5

    # OpenKarto ScanMatcher invariant: half-grid search must never exceed allocated grid side
    # (prevents SIGABRT "Mapper FATAL ERROR - unable to get pointer in probability search!").
    for prefix in ("correlation_search_space", "loop_search_space"):
        dim = float(params[f"{prefix}_dimension"])
        res = float(params[f"{prefix}_resolution"])
        side = int(math.floor(dim / res + 0.5)) + 1
        half_steps = int(math.floor((dim / 2.0) / res + 0.5))
        assert 2 * half_steps + 1 <= side, f"{prefix}: dim={dim}, res={res} overflows Karto grid ({2 * half_steps + 1} > {side})"


def test_in_place_spin_with_asymmetric_wheel_slip_does_not_drift_xy():
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from test_odometry_integration import bridge

    node, update_enc = bridge()
    node.desired_motion = "left"
    node.current_vx = 0.0
    node.get_logger = lambda: SimpleNamespace(info=lambda *a, **k: None, warn=lambda *a, **k: None, error=lambda *a, **k: None)

    # First baseline sample
    update_enc(node, {w: {"ticks": 0} for w in ("m1", "m2", "m3", "m4")}, 0.0, 1, imu_available=True, sample_time=10.0)
    # Asymmetric in-place left spin: left wheels (-10 ticks) slipped vs right wheels (+30 ticks)
    update_enc(
        node,
        {"m1": {"ticks": -10}, "m2": {"ticks": -10}, "m3": {"ticks": 30}, "m4": {"ticks": 30}},
        30.0,
        2,
        imu_available=True,
        sample_time=10.2,
    )
    assert node.current_pose["x"] == 0.0
    assert node.current_pose["y"] == 0.0
    assert abs(node.current_pose["yaw"] - 6.0) < 0.2
    assert node.measured_vx == 0.0


def test_ros2_mqtt_client_compensates_wsl_clock_skew_for_nav2_motion_and_sensors(monkeypatch):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    import mqtt_bridge as pi_module
    import ros2_mqtt_cmd as ros_module
    from unittest.mock import Mock

    clock = SimpleNamespace(mono=100.0, wsl_skew=0.95)
    wsl_time = SimpleNamespace(
        time=lambda: 1798516000.0 + clock.mono + clock.wsl_skew,
        monotonic=lambda: clock.mono,
    )
    pi_time = SimpleNamespace(
        time=lambda: 1798516000.0 + clock.mono,
        monotonic=lambda: clock.mono,
    )
    monkeypatch.setattr(ros_module, "time", wsl_time)
    monkeypatch.setattr(pi_module, "time", pi_time)

    safety = Mock(motion="stop", speed=40)
    safety.drive.return_value = True
    safety.status.return_value = {"motion": "stop", "sonar": {"front": 100.0}}
    pi = pi_module.PiMQTTBridge(robot_id="hc_pi5_01", safety=safety, pose_provider=lambda: {"x": 0.0, "y": 0.0})
    pi._client = Mock()
    pi._client.publish.return_value.rc = 0
    pi._connected = True

    ros = Ros2MqttMotionClient(broker_host="100.93.152.7", robot_id="hc_pi5_01")
    ros._client = Mock()
    ros._client.publish.return_value.rc = 0
    ros._connected = True
    received_statuses = []
    ros.on_status = received_statuses.append
    ros.source = "nav2"

    # 1. Pi publishes telemetry/sensors while WSL clock is +0.95s ahead:
    #    must not be dropped, and must trigger a clock_probe on cmd/system.
    sensor_payload = pi._build_sensor_telemetry()
    clock.mono += 0.08
    ros._on_message(
        ros._client,
        None,
        SimpleNamespace(topic=ros.topic("telemetry/sensors"), payload=json.dumps(sensor_payload).encode(), retain=False),
    )
    assert len(received_statuses) == 1
    probe_topic, probe_raw = ros._client.publish.call_args.args[:2]
    assert probe_topic == "hcrobot/hc_pi5_01/cmd/system"
    probe_body = json.loads(probe_raw)
    assert probe_body["action"] == "clock_probe"

    # 2. Pi processes clock_probe and returns ACK over ~160ms Tailscale RTT.
    clock.mono += 0.08
    pi._on_message(
        pi._client,
        None,
        SimpleNamespace(topic=pi.topic("cmd/system"), payload=probe_raw.encode(), retain=False),
    )
    ack_raw = pi._client.publish.call_args.args[1]
    clock.mono += 0.08
    ros._on_message(
        ros._client,
        None,
        SimpleNamespace(topic=ros.topic("ack"), payload=ack_raw.encode(), retain=False),
    )

    # 3. Nav2 publishes drive:43:42: timestamp is now aligned to Pi's clock and accepted!
    clock.mono += 0.10
    assert ros.publish_command("drive:43:42", qos=1) is True
    motion_raw = ros._client.publish.call_args.args[1]
    clock.mono += 0.08
    pi._on_message(
        pi._client,
        None,
        SimpleNamespace(topic=pi.topic("cmd/motion"), payload=motion_raw.encode(), retain=False),
    )
    motion_ack = json.loads(pi._client.publish.call_args.args[1])
    assert motion_ack["ok"] is True
    assert motion_ack["detail"] == "drive:43:42"
    safety.drive.assert_called_once_with(43, 42)

