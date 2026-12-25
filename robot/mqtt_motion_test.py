"""Offline tests for MQTT control. No broker or physical motor required."""
import json
import threading
import time
from types import SimpleNamespace
from unittest.mock import Mock

from mqtt_bridge import PiMQTTBridge
from ros2_configs.ros2_mqtt_cmd import Ros2MqttMotionClient, build_motion_payload


def test_replay_retained_and_stale():
    pi = PiMQTTBridge(safety=Mock())
    cmd = build_motion_payload("forward")
    assert not pi._receive_motion(cmd, True)[0]
    assert not pi._receive_motion(dict(cmd, ts=time.time()-20), False)[0]
    assert pi._receive_motion(cmd, False)[0]
    assert not pi._receive_motion(cmd, False)[0]
    pi.safety.command.assert_called_once_with("forward")
    assert pi._receive_motion({"command": "stop"}, False)[0]
    pi.safety.stop.assert_called_once()
    assert not pi._receive_motion(cmd, False)[0]


def test_disconnect_stops_only_active_remote_drive():
    pi = PiMQTTBridge(safety=Mock())
    pi._on_disconnect(None, None)
    pi.safety.stop.assert_not_called()
    assert pi._receive_motion(build_motion_payload("drive:30:30"), False)[0]
    pi._on_disconnect(None, None)
    pi.safety.stop.assert_called_once()
    assert not pi._watchdog.active


def test_watchdog_without_sensor_thread():
    pi = PiMQTTBridge(safety=Mock())
    stopped = threading.Event()
    pi.safety.stop.side_effect = stopped.set
    pi._watchdog.timeout = 0.1
    assert pi._receive_motion(build_motion_payload("forward"), False)[0]
    thread = threading.Thread(target=pi._watch_motion)
    thread.start()
    try:
        assert stopped.wait(1)
    finally:
        pi.stop()
        thread.join(1)
    assert not thread.is_alive()


def test_bridge_status_and_motion():
    ros = Ros2MqttMotionClient(broker_host="localhost")
    assert not ros.publish_command("forward")
    ros.on_status = Mock()
    ros._client = Mock()
    ros._client.publish.return_value.rc = 0
    ros._on_connect(ros._client, None, {}, 0)
    pi = PiMQTTBridge(safety=Mock())
    ros._client.subscribe.assert_called_once_with(pi.topic("telemetry/sensors"), qos=0)
    assert ros.publish_command("forward")
    topic, raw = ros._client.publish.call_args.args
    pi._publish_ack = Mock()
    pi._on_message(None, None, SimpleNamespace(topic=topic, payload=raw.encode(), retain=False))
    pi.safety.command.assert_called_once_with("forward")
    msg = SimpleNamespace(topic=pi.topic("telemetry/sensors"), payload=json.dumps({"ts": time.time(), "safety": {"motion":"forward"}}), retain=False)
    ros._on_message(None, None, msg)
    assert json.loads(ros.on_status.call_args.args[0])["type"] == "pi_status"
    msg.retain = True
    ros._on_message(None, None, msg)
    ros.on_status.assert_called_once()


def test_vision_lease_and_motion_topics():
    from pi_mqtt import PiServiceClient, broker_settings
    link = PiServiceClient("vision", broker_settings({"id": "pi-test"}))
    link._client = Mock()
    msg = SimpleNamespace(topic=link.topic("vision/request"), retain=False,
                          payload=json.dumps({"ts": time.time()}).encode())
    assert not link.vision_requested(time.monotonic())
    link._on_message(None, None, msg)
    assert link.vision_requested(time.monotonic())
    assert not link.vision_requested(time.monotonic() + 6)
    link.vision_until = 0
    msg.retain = True
    link._on_message(None, None, msg)
    assert not link.vision_requested(time.monotonic())

    ros = Ros2MqttMotionClient(broker_host="localhost", robot_id="pi-test")
    ros.on_motion = Mock()
    ros.on_persons = Mock()
    msg.topic = link.topic("telemetry/motion")
    msg.payload = json.dumps({"motion": "forward", "ts": time.time()}).encode()
    ros._on_message(None, None, msg)
    ros.on_motion.assert_not_called()
    msg.retain = False
    ros._on_message(None, None, msg)
    ros.on_motion.assert_called_once_with("forward")
    msg.topic = link.topic("vision/persons")
    msg.payload = json.dumps({"timestamp": time.time() - 15}).encode()
    ros._on_message(None, None, msg)
    ros.on_persons.assert_not_called()


def test_lidar_uses_mqtt_only_for_motion_and_brakes_locally():
    from scripts.lidar_service import RPLidarSLAMCore
    core = RPLidarSLAMCore.__new__(RPLidarSLAMCore)
    core.pi_motor, core.safety, core.mqtt_bridge = Mock(), Mock(), Mock()
    core.front_safety_distance = 0.3
    core.get_front_distance = lambda: 2
    assert core.send_motor_command("forward", speed=30)
    core.mqtt_bridge.publish_motion.assert_called_once_with("forward", 30)
    assert not core.pi_motor.mock_calls
    core.mqtt_bridge.publish_motion.return_value = False
    assert not core.send_motor_command("forward", speed=30)
    core.mqtt_bridge.brake_local.assert_called_once()
    core.get_front_distance = lambda: 0.2
    assert not core.send_motor_command("forward")
    assert core.mqtt_bridge.brake_local.call_count == 2


def test_mqtt_tcp_round_trip():
    """Optional broker test. No access to external brokers, GPIO, ROS or cameras."""
    import asyncio
    import socket
    import sys
    from pathlib import Path
    import pytest
    pytest.importorskip("paho.mqtt.client")
    broker_module = pytest.importorskip("amqtt.broker")
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
    from app.services.hardware.mqtt_bridge import BackendMQTTBridge
    from pi_mqtt import PiServiceClient
    from ros2_configs.vision_mqtt import vision_message

    async def wait_until(predicate):
        deadline = time.monotonic() + 4
        while not predicate():
            assert time.monotonic() < deadline, "Timeout waiting for MQTT"
            await asyncio.sleep(.025)

    async def exercise():
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        broker = broker_module.Broker({
            "listeners": {"default": {"type": "tcp", "bind": f"127.0.0.1:{port}"}},
            "plugins": {"amqtt.plugins.authentication.AnonymousAuthPlugin": {"allow_anonymous": True}},
        })
        await broker.start()
        cfg = dict(broker_host="127.0.0.1", broker_port=port, robot_id="sim", topic_prefix="test")
        backend = BackendMQTTBridge(**cfg)
        ros = Ros2MqttMotionClient(**cfg)
        vision = PiServiceClient("vision", dict(cfg, enabled=True, keepalive=10, username=None))
        safety = Mock(motion="stop")
        safety.status.return_value = {"motion": "stop"}
        safety.command.side_effect = lambda cmd: setattr(safety, "motion", cmd)
        safety.stop.side_effect = lambda: setattr(safety, "motion", "stop")
        pi = PiMQTTBridge(**cfg, safety=safety, hardware_provider=lambda: {}, pose_provider=lambda: {})
        pi._watchdog.timeout = 0.5
        motions, persons, sensors = [], [], []
        ros.on_motion, ros.on_status = motions.append, sensors.append
        ros.on_persons = lambda data: persons.append(json.loads(vision_message(data)))
        try:
            assert backend.start() and ros.start() and pi.start()
            vision.start()
            await wait_until(lambda: backend.is_robot_online() and sensors and motions)
            response = await asyncio.to_thread(backend.publish_motion_command, "forward", wait_ack_sec=2)
            assert response.get("acked") and response["ack"]["ok"], response
            await wait_until(lambda: "forward" in motions)
            assert ros.publish_command("stop")
            await wait_until(lambda: safety.motion == "stop")
            ros.request_vision()
            await wait_until(lambda: vision.vision_requested(time.monotonic()))
            assert vision.publish_persons({"timestamp": time.time(), "type": "person_detections", "count": 1})
            await wait_until(lambda: persons)
            assert persons[0]["count"] == 1
            await asyncio.to_thread(backend.stop)
            await asyncio.to_thread(ros.close)
            # Pi-local commands still go through the broker without the laptop.
            assert pi.publish_motion("left", 30)
            await wait_until(lambda: safety.motion == "left")
            safety.set_speed.assert_called_with(30)
            await wait_until(lambda: safety.motion == "stop")
            assert pi.publish_motion("right", 35)
            await wait_until(lambda: safety.motion == "right")
            await asyncio.to_thread(pi._client.disconnect)
            await wait_until(lambda: not pi.connected and safety.motion == "stop")
        finally:
            for close in (vision.close, ros.close, backend.stop, pi.stop):
                await asyncio.to_thread(close)
            await broker.shutdown()

    asyncio.run(exercise())


def test_local_brake_rejects_already_queued_move():
    pi = PiMQTTBridge(safety=Mock())
    move = build_motion_payload("forward", ts=time.time() - 0.05)
    assert pi.brake_local()
    assert not pi._receive_motion(move, False)[0]
    pi.safety.command.assert_not_called()


def test_backend_wsl_mqtt_settings(monkeypatch):
    import os
    import sys
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
    from app.services.hardware.ros2_runtime_service import Ros2RuntimeService, settings

    monkeypatch.setenv("WSLENV", "OTHER/u:MQTT_PASSWORD/w")
    monkeypatch.setattr(settings, "MQTT_BROKER_HOST", "broker.test")
    monkeypatch.setattr(settings, "MQTT_PASSWORD", "sample-only")
    env = Ros2RuntimeService._mqtt_environment()
    assert env["MQTT_BROKER_HOST"] == "broker.test"
    assert env["MQTT_PASSWORD"] == "sample-only"
    assert "MQTT_PASSWORD/u" in env["WSLENV"].split(":")
    assert "OTHER/u" in env["WSLENV"].split(":")
    assert os.environ["WSLENV"] == "OTHER/u:MQTT_PASSWORD/w"
