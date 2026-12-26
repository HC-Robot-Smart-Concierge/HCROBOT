"""Offline tests for MQTT control. No broker or physical motor required."""
import json
import threading
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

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


class FakeNav:
    def __init__(self, link):
        from concurrent.futures import Future
        self.link = link
        self.pose = [0, 0, 0]
        self.reason = ""
        self.session = "test-session"
        self.accept = Future()
        self.result = Future()
        self.submit = Mock(return_value=self.accept)
        self.follow_ready = Mock(return_value=True)
        self.route_blocked = Mock(return_value="")
        self.legs = []
        self.outcome = lambda state: state
        self.log_error = lambda error: (_ for _ in ()).throw(AssertionError(error))

    def accept_goal(self):
        self.accept.set_result(SimpleNamespace(accepted=True, get_result_async=lambda: self.result))

    def follow_leg(self, leg, final):
        from concurrent.futures import Future
        self.legs.append((leg[0]["x"], leg[1]["x"], final))
        self.accept, self.result = Future(), Future()
        return self.accept

    def brake(self):
        assert self.link.nav_session is None
        self.link.publish_command("stop")

    def blocked(self, now):
        return self.reason

    def target_blocked(self, target):
        return ""

    def stop(self):
        self.link.publish_command("stop")


def mission_message():
    return dict(cmd_id="cmd1", action="navigate_endpoint", ts=time.time(), robot_id="sim",
                payload=dict(mission_id="a" * 32, map_id="map_main", map_version="v1",
                             x=1.2, y=0.5, yaw=0, session="test-session"))


def test_mission_admission_and_recovery(tmp_path):
    from ros2_configs.pi_mission import PiMission
    link = Mock(robot_id="sim", connected=True, nav_session=None)
    nav = FakeNav(link)
    path = tmp_path / "missions.db"
    mission = PiMission(path, link, nav, "map_main", "v1")
    msg = mission_message()
    for updates in (dict(x=float("nan")), dict(session="stopped"), dict(map_version="old"),
                    dict(map_id="another"), dict(mission_id="bad")):
        mission.enqueue(dict(msg, payload={**msg["payload"], **updates}))
        mission.tick()
    mission.enqueue(dict(msg, ts=time.time()-10))
    mission.tick()
    nav.reason = "not_localized"
    mission.enqueue(msg)
    mission.tick()
    nav.submit.assert_not_called()
    nav.reason = ""
    mission.enqueue(msg)
    mission.tick()
    assert not link.nav_session
    nav.accept_goal()
    mission.tick()
    assert link.nav_session == nav.session
    mission.enqueue(dict(msg, payload={**msg["payload"], "mission_id": "b"*32}))
    mission.tick()
    nav.submit.assert_called_once()
    # Simulate a crash, i.e. no graceful close().
    mission.db.close()
    link.nav_session = None
    nav = FakeNav(link)
    restored = PiMission(path, link, nav, "map_main", "v1")
    restored.enqueue(msg)
    restored.tick()
    assert restored.latest["state"] == "INTERRUPTED" and not link.nav_session
    nav.submit.assert_not_called()
    restored.close()


def test_local_faults_and_stop_close_velocity_gate(tmp_path):
    from ros2_configs.pi_mission import PiMission
    for event in ("not_localized", "lidar_offline", "encoder_offline", "stop", "local_broker_lost"):
        link = Mock(robot_id="sim", connected=True, nav_session=None)
        nav = FakeNav(link)
        runner = PiMission(tmp_path / event, link, nav, "map_main", "v1")
        runner.enqueue(mission_message())
        runner.tick()
        nav.accept_goal()
        runner.tick()
        assert link.nav_session
        if event == "stop":
            nav.session = "after-stop"
        elif event == "local_broker_lost":
            link.connected = False
        else:
            nav.reason = event
        runner.tick()
        link.publish_command.assert_called_once_with("stop")
        assert not link.nav_session
        assert runner.latest["state"] == ("CANCELED" if event == "stop" else "FAILED")
        runner.close()


def test_pi_nav_ignores_external_velocity_and_invalidates_old_session(monkeypatch):
    monkeypatch.setenv("HCROBOT_PI_NAV", "1")
    pi = PiMQTTBridge(safety=Mock())
    assert not pi._receive_motion(build_motion_payload("forward"), False)[0]
    move = dict(build_motion_payload("left"), session=pi.nav_session)
    assert pi._receive_motion(move, False, nav=True)[0]
    assert pi._handle_system_payload({"action": "stop"})[0]
    assert not pi._receive_motion(dict(move, ts=time.time()), False, nav=True)[0]
    pi.safety.command.assert_called_once_with("left")
    pi.safety.stop.assert_called_once()


def route_message():
    msg = mission_message()
    msg["action"] = "follow_route"
    msg["payload"].update(route_id="route-1", repeat_count=2, points=[
        dict(x=x, y=0.3, yaw=0.0) for x in (0.0, 0.7, 0.0)])
    return msg


@pytest.mark.parametrize("event", ["stop", "sensor", "blocked", "timeout", "rejected", "server", "restart"])
def test_route_interruption_never_starts_another_leg(event, tmp_path):
    from ros2_configs.pi_mission import PiMission
    link = Mock(robot_id="sim", connected=True, nav_session=None)
    nav = FakeNav(link)
    db = tmp_path / "pi.db"
    runner = PiMission(db, link, nav, "map_main", "v1")
    runner.enqueue(route_message())
    runner.tick()
    nav.accept_goal()
    runner.tick()
    nav.result.set_result("SUCCEEDED")
    runner.tick()
    assert not link.nav_session and len(nav.legs) == 1
    if event == "rejected":
        nav.accept.set_result(SimpleNamespace(accepted=False))
    else:
        nav.accept_goal()
        runner.tick()
        assert link.nav_session
    if event == "stop":
        nav.session = "braked"
    elif event == "sensor":
        nav.reason = "not_localized"
    elif event == "blocked":
        nav.route_blocked.return_value = "unsafe_leg"
        nav.result.set_result("SUCCEEDED")
    elif event == "timeout":
        runner.started -= 121
    elif event == "server":
        nav.follow_ready.return_value = False
    elif event == "restart":
        runner.db.close()
        link.nav_session = None
        runner = PiMission(db, link, nav, "map_main", "v1")
    runner.tick()
    expected = {"stop": "CANCELED", "restart": "INTERRUPTED"}.get(event, "FAILED")
    assert runner.latest["state"] == expected
    assert not link.nav_session
    runner.enqueue(route_message())
    runner.tick()
    nav.submit.assert_called_once()
    assert len(nav.legs) == 1 and runner.latest["state"] == expected
    runner.close()


def test_invalid_route_and_retained_commands_do_not_start():
    from ros2_configs.pi_mission import PiMission
    ros = Ros2MqttMotionClient(broker_host="localhost", robot_id="sim")
    ros.publish_event = Mock()
    nav = FakeNav(ros)
    runner = PiMission(":memory:", ros, nav, "map_main", "v1")
    msg = route_message()
    ros._on_message(None, None, SimpleNamespace(topic=ros.topic("cmd/mission"), retain=True,
                                               payload=json.dumps(msg).encode()))
    runner.tick()
    points = msg["payload"]["points"]
    for change in (dict(points=points[:2]), dict(points=[points[0]] * 3), dict(points=points * 67),
                   dict(repeat_count=True), dict(repeat_count=0), dict(repeat_count=101),
                   dict(points=[points[0], dict(points[1], x=float("inf")), points[2]])):
        runner.enqueue(dict(msg, payload={**msg["payload"], **change}))
        runner.tick()
    nav.submit.assert_not_called()
    assert runner.latest["state"] == "IDLE"
    runner.close()


@pytest.mark.parametrize("route", [False, True], ids=["endpoint", "two_laps"])
def test_pi_navigation_without_backend(monkeypatch, tmp_path, route):
    """Run real MQTT TCP and API handlers with simulated DB, Nav2 and hardware."""
    import asyncio
    import socket
    import sys
    from pathlib import Path
    import pytest
    pytest.importorskip("paho.mqtt.client")
    broker_module = pytest.importorskip("amqtt.broker")
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
    from app.services.hardware.mqtt_bridge import BackendMQTTBridge
    from app.services.hardware.pi_map import navigation_map
    from app.api.v1.endpoints.operations import robot_hardware as api
    from ros2_configs.pi_mission import PiMission

    monkeypatch.setenv("HCROBOT_PI_NAV", "1")
    monkeypatch.setattr(api.settings, "PI_NAV_PROFILE", "RC-001")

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
        monkeypatch.setattr(api, "mqtt_bridge", backend)
        ros = Ros2MqttMotionClient(**cfg)
        safety = Mock(motion="stop")
        safety.status.return_value = {"motion": "stop", "sonar_age": 0.01}
        safety.command.side_effect = lambda cmd: setattr(safety, "motion", cmd)
        safety.stop.side_effect = lambda: setattr(safety, "motion", "stop")
        pi = PiMQTTBridge(**cfg, safety=safety, hardware_provider=lambda: {}, pose_provider=lambda: {})
        nav = FakeNav(ros)
        nav.session = None
        ros.on_status = lambda raw: setattr(nav, "session", json.loads(raw)["nav_session"])
        runner = PiMission(tmp_path / "real.db", ros, nav, "map_main", navigation_map("map_main")[1])
        task = api.EndpointMission(robot_id="RC-001", mission_id="d"*32, map_id="map_main", x=1, y=2, yaw=0)
        if route:
            from app.services.workflow_runtime import workflow_runtime
            points = [dict(p, id=str(i), name=f"Point {i}") for i, p in enumerate(route_message()["payload"]["points"])]
            data = dict(map_id="map_main", points=points)
            task = api.RouteMission(robot_id="RC-001", mission_id="d"*32, map_id="map_main",
                                    route_id="route-1", route=data, repeat_count=2)
            repo = Mock(get_by_id=AsyncMock(return_value=SimpleNamespace(
                is_active=True, execution_config={"route": data})))
            monkeypatch.setattr(api.MapRepository, "list_zones", AsyncMock(return_value=[]))
            monkeypatch.setattr(workflow_runtime, "current_workflows", AsyncMock(return_value={"robot": None}))

        async def send():
            if route:
                return await api.send_robot_route(task, repo)
            return await asyncio.to_thread(api.send_robot_mission, task)

        async def wait_until(predicate):
            deadline = time.monotonic() + 6
            while not predicate():
                assert time.monotonic() < deadline, "MQTT timeout"
                runner.tick()
                await asyncio.sleep(.025)

        try:
            assert backend.start() and ros.start() and pi.start()
            await wait_until(lambda: backend.get_mission_status().get("session") and
                             backend.get_mission_status()["online"])
            assert not ros.publish_command("forward")
            sending = asyncio.create_task(send())
            await wait_until(lambda: nav.submit.called)
            assert not sending.done()
            nav.accept_goal()
            await wait_until(sending.done)
            assert (await sending)["confirmed"]
            if route:
                nav.result.set_result("SUCCEEDED")  # Arrived at the first vertex.
                runner.tick()
                nav.accept_goal()
                runner.tick()
                assert nav.legs == [(0.0, 0.7, False)]
            await asyncio.to_thread(backend.stop)
            # No backend or Dashboard present. A new local motion command still reaches the motor.
            assert ros.publish_command("forward")
            await wait_until(lambda: safety.motion == "forward")
            nav.result.set_result("SUCCEEDED")
            await wait_until(lambda: safety.motion == "stop")
            if route:
                for lap, index in [(1, 2), (2, 1), (2, 2)]:
                    assert runner.latest["progress"] == dict(lap=lap, point_index=index)
                    assert not ros.publish_command("forward")
                    nav.accept_goal()
                    runner.tick()
                    assert ros.publish_command("forward")
                    await wait_until(lambda: safety.motion == "forward")
                    nav.result.set_result("SUCCEEDED")
                    await wait_until(lambda: safety.motion == "stop")
                assert nav.legs == [(0.0, 0.7, False), (0.7, 0.0, True)] * 2
            assert not ros.publish_command("forward")
            backend = BackendMQTTBridge(**cfg)
            monkeypatch.setattr(api, "mqtt_bridge", backend)
            assert backend.start()
            await wait_until(lambda: api.robot_mission("RC-001").get("online"))
            snapshot = api.robot_mission("RC-001")
            assert snapshot["state"] == "SUCCEEDED" and snapshot["mission_id"] == task.mission_id
            if route:
                assert snapshot["progress"] == dict(lap=2, point_index=2)
            retry = asyncio.create_task(send())
            await wait_until(retry.done)
            assert (await retry)["detail"] == "SUCCEEDED"
            nav.submit.assert_called_once()
        finally:
            runner.close()
            for close in (ros.close, backend.stop, pi.stop):
                await asyncio.to_thread(close)
            await broker.shutdown()

    asyncio.run(exercise())
