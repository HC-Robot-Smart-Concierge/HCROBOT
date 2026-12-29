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
    pi = PiMQTTBridge(safety=Mock(motion="stop", speed=30))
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
    ros._client.subscribe.assert_any_call(pi.topic("telemetry/sensors"), qos=0)
    ros._client.subscribe.assert_any_call(pi.topic("ack"), qos=1)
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


def test_early_turn_requires_positive_ack_for_current_brake():
    ros = Ros2MqttMotionClient(broker_host="localhost")
    ros._client = Mock()
    ros._client.publish.return_value.rc = 0
    ros._on_connect(ros._client, None, {}, 0)
    assert ros.publish_command("stop")
    stop_id = json.loads(ros._client.publish.call_args.args[1])["cmd_id"]
    def ack(cmd_id, ok, retained=False):
        ros._on_message(None, None, SimpleNamespace(topic=ros.topic("ack"), retain=retained,
                        payload=json.dumps({"cmd_id": cmd_id, "ok": ok})))
    ack("other", True)
    ack(stop_id, True, retained=True)
    ack(stop_id, False)
    assert ros.stop_ack_at == 0
    before = time.monotonic()
    ack(stop_id, True)
    assert before <= ros.stop_ack_at <= time.monotonic()
    assert ros.publish_command("stop")
    ack(stop_id, True)
    assert ros.stop_ack_at == 0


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
    core = RPLidarSLAMCore(port="mock")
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


def test_mqtt_tcp_round_trip(tmp_path, monkeypatch):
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
        service_cfg = dict(cfg, enabled=True, keepalive=10, username=None)
        vision = PiServiceClient("vision", service_cfg)
        camera = PiServiceClient("camera", service_cfg)
        safety = Mock(motion="stop")
        safety.status.return_value = {"motion": "stop"}
        safety.command.side_effect = lambda cmd: setattr(safety, "motion", cmd)
        safety.stop.side_effect = lambda: setattr(safety, "motion", "stop")
        from scripts.pi_eco import EcoController
        from scripts import lidar_service, wifi_adapter
        monkeypatch.setattr(lidar_service.pi_power_monitor, "get", lambda: {"ext5v_v": 5.01})
        monkeypatch.setattr(wifi_adapter, "PREFERENCE", tmp_path / "wifi.json")
        monkeypatch.setattr(wifi_adapter, "WATCH", tmp_path / "watch.json")
        monkeypatch.setattr(wifi_adapter, "inventory", lambda: [
            dict(interface="wlx123", kind="usb", metric=600, connected=True)])
        wifi_adapter.write_json(wifi_adapter.WATCH, dict(ts=time.time(), interface="wlx123", state="active"))
        eco = EcoController(tmp_path / "eco.json")
        pi = PiMQTTBridge(**cfg, safety=safety, eco=eco, pose_provider=lambda: {},
                          hardware_provider=lambda: {"wifi": {"adapter": wifi_adapter.snapshot()}})
        pi._watchdog.timeout = 0.5
        motions, persons, sensors = [], [], []
        ros.on_motion, ros.on_status = motions.append, sensors.append
        ros.on_persons = lambda data: persons.append(json.loads(vision_message(data)))
        try:
            # Register subscribers before the publisher to avoid concurrent
            # subscription changes during aMQTT's retained-message scan.
            assert backend.start()
            await wait_until(backend.is_broker_connected)
            assert ros.start()
            await wait_until(lambda: ros.connected)
            vision.start()
            await wait_until(vision._client.is_connected)
            camera.start()
            await wait_until(camera._client.is_connected)
            assert pi.start()
            await wait_until(lambda: backend.is_robot_online() and sensors and motions and camera._video_link)
            await wait_until(lambda: backend.get_status()["command_clock_offset_ms"] is not None)
            assert not camera.video_limited
            result = await asyncio.to_thread(backend.publish_system_command, "set_wifi_adapter",
                                             {"mode": "usb"}, wait_ack_sec=2)
            assert result["acked"] and result["ack"]["detail"] == "wifi_adapter:usb"
            await wait_until(lambda: ((backend.get_latest_hardware() or {}).get("wifi") or {})
                             .get("adapter", {}).get("mode") == "usb")
            assert backend.get_latest_hardware()["wifi"]["adapter"]["robot_id"] == "sim"
            for mode in ("eco", "normal"):
                result = await asyncio.to_thread(backend.publish_system_command, "set_eco_mode",
                                                 {"mode": mode}, wait_ack_sec=2)
                assert result.get("acked") and result["ack"]["detail"] == "eco_mode:" + mode
                await wait_until(lambda: camera.eco_active == (mode == "eco")
                                 and (backend.get_latest_hardware() or {}).get("eco", {}).get("mode") == mode)
            assert safety.motion == "stop"
            response = await asyncio.to_thread(backend.publish_motion_command, "forward", wait_ack_sec=2)
            assert response.get("acked") and response["ack"]["ok"], response
            assert backend.get_status()["last_ack_age_sec"] is not None
            await wait_until(lambda: "forward" in motions)
            assert ros.publish_command("stop")
            await wait_until(lambda: safety.motion == "stop")
            ros.request_vision()
            await wait_until(lambda: vision.vision_requested(time.monotonic()))
            assert vision.publish_persons({"timestamp": time.time(), "type": "person_detections", "count": 1})
            await wait_until(lambda: persons)
            assert persons[0]["count"] == 1
            await wait_until(lambda: ros._stop_id is None)
            assert ros._ack_rtt_ms is not None
            await asyncio.to_thread(ros.close)
            # Reproduce E-STOP in the gap between reverse and turn over actual TCP.
            await wait_until(lambda: time.monotonic() >= pi._manual_until)
            core = _live_lidar()
            core.safety, core.mqtt_bridge = safety, pi
            pi._on_halt, pi._job_cancelled = core.cancel_motion, core._job_cancel.is_set
            core._fused_side_distances_m = lambda: dict(front=.2, rear=2., left=2., right=1.)
            core.active_goal = {"x": 2., "y": 0.}
            core.nav_path = [(2., 0.)]
            assert core._start_job(core._navigation_loop, "NAVIGATING")
            await wait_until(lambda: safety.motion == "backward")
            locked = await asyncio.to_thread(backend.publish_confirmed_motion, "emergency_stop")
            assert locked["ok"] and locked["ack"]["emergency_stopped"]
            key = locked["ack"]["estop_id"]
            await wait_until(lambda: not core._motion_thread.is_alive())
            assert core.status == "EMERGENCY_STOPPED" and safety.motion == "stop"
            assert safety.command.call_args.args == ("backward",)
            assert not await asyncio.to_thread(pi.publish_motion, "left", 30)
            rejected = await asyncio.to_thread(backend.publish_confirmed_motion, "forward", speed=42)
            assert not rejected["ok"] and safety.motion == "stop"
            assert not pi.local_command("forward")
            await asyncio.sleep(1.05)
            reset = await asyncio.to_thread(
                backend.publish_confirmed_motion, "reset_emergency_stop", estop_id=key)
            assert reset["ok"] and not pi.emergency_stopped and safety.motion == "stop"
            await asyncio.sleep(0.28)
            # An expired move must produce a negative ACK and reach the video
            # subscriber via the usual sensor feed without touching the motors.
            expired = build_motion_payload("forward", ts=time.time() - .8)
            pi._client.publish(pi.topic("cmd/motion"), json.dumps(expired), qos=1)
            await wait_until(lambda: camera.video_limited and (backend.get_status()["motion_link"] or {}).get("weak"))
            assert safety.motion == "stop"
            assert backend.get_status()["motion_link"]["dropped"] == 1
            assert any(event["stage"] == "motion_link" and "trễ" in event["summary"]
                       for event in backend._trace_events)
            await asyncio.to_thread(backend.stop)
            # Pi-local commands still go through the broker without the laptop.
            assert await asyncio.to_thread(pi.publish_motion, "left", 30)
            await wait_until(lambda: safety.motion == "left")
            safety.set_speed.assert_called_with(30)
            await wait_until(lambda: safety.motion == "stop")
            assert await asyncio.to_thread(pi.publish_motion, "right", 35)
            await wait_until(lambda: safety.motion == "right")
            await asyncio.to_thread(pi._client.disconnect)
            await wait_until(lambda: not pi.connected and safety.motion == "stop")
        finally:
            for close in (camera.close, vision.close, ros.close, backend.stop, pi.stop):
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


def test_endpoint_profile_rejects_routes_and_workflows_before_admission(tmp_path):
    from ros2_configs.pi_mission import PiMission

    link = Mock(robot_id="sim", connected=True, nav_session=None)
    nav = FakeNav(link)
    runner = PiMission(tmp_path / "single.db", link, nav, "map_main", "v1", endpoint_only=True)
    try:
        for msg in [route_message(), dict(mission_message(), action="workflow")]:
            runner.enqueue(msg)
            runner.tick()
        acks = [body for (topic, body), _ in link.publish_event.call_args_list if topic == "ack"]
        assert len(acks) == 2 and all(not a["ok"] and a["detail"] == "endpoint_only" for a in acks)
        assert runner.db.execute("SELECT COUNT(*) FROM missions").fetchone()[0] == 0
        nav.submit.assert_not_called()
        nav.route_blocked.assert_not_called()
        runner.enqueue(mission_message())
        runner.tick()
        nav.accept_goal()
        runner.tick()
        assert runner.latest["state"] == "RUNNING"
        nav.result.set_result("SUCCEEDED")
        runner.tick()
        nav.submit.assert_called_once()
        assert runner.latest["state"] == "SUCCEEDED" and link.nav_session is None
    finally:
        runner.close()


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


def test_controller_switch_guards_motion_and_persists(tmp_path, monkeypatch):
    monkeypatch.setenv("HCROBOT_PI_NAV", "1")
    state = tmp_path / "var" / "nav-controller"
    safety = Mock(motion="stop", speed=30)
    safety.stop.side_effect = lambda: setattr(safety, "motion", "stop")
    safety.command.side_effect = lambda cmd: setattr(safety, "motion", cmd) or True
    pi = PiMQTTBridge(safety=safety, controller_path=state)
    def change(target):
        return dict(cmd_id="mode1", command="set_controller", robot_id=pi.robot_id, ts=time.time(),
                    session=pi.nav_session, controller=target, epoch=pi.controller_epoch)

    msg = change("wsl")
    for command, retained, nav in [(msg, True, True), (msg, False, False),
                                   (dict(msg, ts=time.time()-25), False, True),
                                   (dict(msg, session="old"), False, True),
                                   (dict(msg, controller="unknown"), False, True)]:
        assert not pi._receive_motion(command, retained, nav=nav)[0]
    safety.motion = "forward"
    assert pi._receive_motion(msg, False, nav=True) == (False, "busy")
    assert not state.exists() and pi.controller == "pi"
    safety.motion = "stop"
    assert pi._receive_motion(msg, False, nav=True) == (True, "controller_wsl")
    assert pi.nav_session != msg["session"]
    assert state.read_text().strip() == "wsl"
    assert not pi._receive_motion(msg, False, nav=True)[0]
    assert not pi._receive_motion(dict(build_motion_payload("forward"), session=pi.nav_session), False, nav=True)[0]
    safety.command.assert_not_called()

    reboot = PiMQTTBridge(safety=safety, controller_path=state)
    assert reboot.controller == "wsl"
    assert reboot._receive_motion(dict(build_motion_payload("forward"), source="nav2"), False)[0]
    assert reboot._receive_motion(build_motion_payload("stop"), False)[0]
    assert pi._receive_motion(change("pi"), False, nav=True)[0]
    assert state.read_text().strip() == "pi"
    assert not pi._receive_motion(dict(build_motion_payload("forward"), source="nav2"), False)[0]
    assert pi.emergency_stop()
    assert not pi._receive_motion(change("wsl"), False, nav=True)[0]
    assert pi.emergency_stopped and pi.controller == "pi"


def test_controller_switch_rejects_unconfirmed_or_inflight_mission(tmp_path):
    from ros2_configs.pi_mission import PiMission
    link = Mock(robot_id="sim", connected=True)
    nav = FakeNav(link)
    nav.controller, nav.controller_epoch = "pi", "old"
    nav.stationary = Mock(return_value=True)
    runner = PiMission(tmp_path / "mode-test.db", link, nav, "map_main", "v1")
    try:
        msg = dict(action="set_controller", cmd_id="mode", robot_id="sim", ts=time.time(),
                   payload=dict(epoch="old", controller="wsl", sync_session=runner.sync_session))
        runner.latest["state"] = "RUNNING"
        runner._receive(msg, time.monotonic())
        assert link.publish_event.call_args.args[1]["detail"] == "busy"
        runner.latest["state"] = "IDLE"
        nav.stationary.return_value = False
        runner._receive(msg, time.monotonic())
        assert link.publish_event.call_args.args[1]["detail"] == "busy"
        nav.stationary.return_value = True
        runner._receive(msg, time.monotonic())
        assert link.publish_event.call_args.args[0] == "cmd/nav_motion"
        runner._receive(mission_message(), time.monotonic())
        assert link.publish_event.call_args.args[1]["detail"] == "busy"
        nav.controller, nav.controller_epoch = "wsl", "new"
        runner.tick()
        runner._receive(mission_message(), time.monotonic())
        assert link.publish_event.call_args.args[1]["detail"] == "wsl_exclusive"
        nav.submit.assert_not_called()
    finally:
        runner.close()


def test_pi_nav_emergency_stop_and_guarded_reset(monkeypatch):
    monkeypatch.setenv("HCROBOT_PI_NAV", "1")
    safety = Mock(motion="stop", speed=40)
    pi = PiMQTTBridge(safety=safety, broker_host="127.0.0.1")
    safety.status.side_effect = lambda: {"sonar_age": 0.01}
    pi._publish_ack = Mock()

    def send(command, *, nav=False, retained=False, **extra):
        payload = dict(build_motion_payload(command), **extra)
        msg = SimpleNamespace(topic=pi.topic("cmd/nav_motion" if nav else "cmd/motion"),
                              payload=json.dumps(payload).encode(), retain=retained)
        pi._on_message(None, None, msg)
        return pi._publish_ack.call_args.args[1:]

    session = pi.nav_session
    assert send("forward", nav=True, session=session)[0]
    assert send("emergency_stop", ts=0) == (True, "emergency_stop")
    assert pi.emergency_stopped and pi.nav_session != session
    safety.stop.assert_called_once()
    assert pi._build_sensor_telemetry()["safety"]["nav_session"] is None
    assert send("emergency_status") == (True, "emergency_status")
    assert not send("reset_emergency_stop", estop_id="incorrect")[0]
    assert not send("reset_emergency_stop", retained=True, estop_id=pi._estop_id)[0]
    assert not send("reset_emergency_stop", estop_id=pi._estop_id)[0]
    pi._last_intent -= 2
    assert send("reset_emergency_stop", estop_id=pi._estop_id) == (True, "estop_reset")
    assert send("forward", nav=True, session=session) == (False, "pi_nav_exclusive")
    safety.command.assert_called_once_with("forward")


def test_onboard_brake_ack_must_precede_next_velocity(monkeypatch):
    monkeypatch.setenv("HCROBOT_PI_NAV", "1")
    pi = PiMQTTBridge(safety=Mock(motion="stop"))
    ros = Ros2MqttMotionClient(broker_host="127.0.0.1")
    ros.on_mission = Mock()
    ros.nav_session = pi.nav_session
    client = ros._client = Mock()
    client.publish.return_value.rc = 0
    ros._on_connect(client, None, {}, 0)
    client.subscribe.assert_any_call(ros.topic("ack"), qos=1)
    client.subscribe.assert_any_call(ros.topic("cmd/mission"), qos=1)
    assert ros.publish_command("stop")
    topic, raw = client.publish.call_args.args
    stop = json.loads(raw)
    assert topic == ros.topic("cmd/nav_motion")
    assert pi._receive_motion(stop, False, nav=True)[0]
    pi._last_motion_ts -= 0.01  # Windows time.time() can stay identical across fast statements.
    assert not pi._manual_override
    assert ros.stop_pending and not ros.publish_command("forward")
    ros._stop_deadline = 0
    assert ros.publish_command("stop")
    assert json.loads(client.publish.call_args.args[1])["cmd_id"] == stop["cmd_id"]
    for ok in [False, True]:
        ack = json.dumps(dict(cmd_id=stop["cmd_id"], ok=ok))
        ros._on_message(None, None, SimpleNamespace(topic=ros.topic("ack"), retain=False, payload=ack))
        assert ros.stop_pending is not ok
        assert ros.publish_command("forward") is ok
    move = json.loads(client.publish.call_args.args[1])
    assert move["session"] == pi.nav_session
    assert pi._receive_motion(move, False, nav=True)[0]
    pi._brake_on_timeout()
    assert pi.nav_session != move["session"]
    assert not pi._receive_motion(dict(move, ts=time.time()), False, nav=True)[0]


def route_message():
    msg = mission_message()
    msg["action"] = "follow_route"
    msg["payload"].update(route_id="route-1", repeat_count=2, points=[
        dict(x=x, y=0.3, yaw=0.0) for x in (0.0, 0.7, 0.0)])
    return msg


def test_resume_interrupted_pi_route_checks_identity_and_rejoins_last_confirmed_point(tmp_path):
    from ros2_configs.pi_mission import PiMission
    path = tmp_path / "recovery.db"
    link = Mock(robot_id="sim", connected=True, nav_session=None)
    nav = FakeNav(link)
    runner = PiMission(path, link, nav, "map_main", "v1")
    original = route_message()
    runner.enqueue(original)
    runner.tick()
    for _ in range(4):
        nav.accept_goal()
        runner.tick()
        nav.result.set_result("SUCCEEDED")
        runner.tick()
    assert runner.latest["progress"] == dict(lap=2, point_index=2)
    runner.db.close()  # Power loss between the second and third points.
    link.nav_session = None
    nav = FakeNav(link)
    nav.controller = "pi"
    nav.stationary = Mock(return_value=True)
    runner = PiMission(path, link, nav, "map_main", "v1")
    runner.tick()
    assert runner.latest["state"] == "INTERRUPTED"
    nav.submit.assert_not_called()
    resume = route_message()
    resume["action"] = "resume_route"
    resume["payload"].update(mission_id="b" * 32, resume_from=original["payload"]["mission_id"])
    for change in ({"resume_from": "c" * 32}, {"route_id": "other"}, {"map_version": "v2"},
                   {"session": "braked"}, {"repeat_count": 3}):
        runner.enqueue({**resume, "payload": {**resume["payload"], **change}})
        runner.tick()
        nav.submit.assert_not_called()
    nav.stationary.return_value = False
    runner.enqueue(resume)
    runner.tick()
    nav.submit.assert_not_called()
    nav.stationary.return_value = True
    runner.enqueue(resume)
    runner.tick()
    assert nav.submit.call_args.args[0]["x"] == .7
    runner.enqueue(resume)
    runner.tick()
    nav.submit.assert_called_once()
    nav.accept_goal()
    runner.tick()
    nav.result.set_result("SUCCEEDED")
    runner.tick()
    assert runner.latest["progress"] == dict(lap=2, point_index=2)
    assert nav.legs == [(.7, .0, True)]
    nav.accept_goal()
    runner.tick()
    nav.result.set_result("SUCCEEDED")
    runner.tick()
    assert runner.latest["state"] == "SUCCEEDED"
    runner.close()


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
        def telemetry(raw):
            data = json.loads(raw)
            nav.session = data["nav_session"]
            nav.controller = data["controller"]
            nav.controller_epoch = data["controller_epoch"]

        ros.on_status = telemetry
        from ros2_configs.pi_maps import MapCache
        from app.services.hardware.pi_sync import PiSync
        from app.services.hardware.ros2_runtime_service import ros2_runtime_service
        nav.stationary = lambda now: safety.motion == "stop"
        cache = MapCache(tmp_path / "cache")
        runner = PiMission(tmp_path / "real.db", ros, nav, "map_main", navigation_map("map_main")[1],
                           endpoint_only=not route, maps=cache)
        sync = PiSync(SimpleNamespace(runtime_dir=tmp_path, maps_dir=ros2_runtime_service.maps_dir), backend)
        # Stub only the radio, never touch the host network.
        pi.radio = Mock(pause_active=False)
        pi.radio.status.return_value = dict(nonce="qa", enabled=True)
        pi.radio.submit.side_effect = lambda command, ack, stop: ack(True, "wifi_timer_armed")
        task = api.EndpointMission(robot_id="RC-001", mission_id="d"*32, map_id="map_main", x=1, y=2, yaw=0)
        from app.services.workflow_runtime import workflow_runtime
        monkeypatch.setattr(workflow_runtime, "current_workflows", AsyncMock(return_value={"robot": None}))
        if route:
            points = [dict(p, id=str(i), name=f"Point {i}") for i, p in enumerate(route_message()["payload"]["points"])]
            data = dict(map_id="map_main", points=points)
            task = api.RouteMission(robot_id="RC-001", mission_id="d"*32, map_id="map_main",
                                    route_id="route-1", route=data, repeat_count=2)
            repo = Mock(get_by_id=AsyncMock(return_value=SimpleNamespace(
                is_active=True, execution_config={"route": data})))
            monkeypatch.setattr(api.MapRepository, "list_zones", AsyncMock(return_value=[]))
        else:
            repo = Mock(list_zones=AsyncMock(return_value=[]))

        async def send():
            if route:
                return await api.send_robot_route(task, repo)
            return await api.send_robot_mission(task, repo)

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
            if not route:
                for mode in ("wsl", "pi"):
                    before = sync.status()
                    change = asyncio.create_task(sync.set_controller(mode, before["epoch"]))
                    await wait_until(change.done)
                    await change
                    assert sync.status()["controller"] == pi.controller == mode
                    assert sync.status()["epoch"] != before["epoch"]
                    assert api.robot_mission("RC-001")["enabled"] == (mode == "pi")
                    if mode == "wsl":
                        with pytest.raises(api.HTTPException) as refused:
                            await send()
                        assert refused.value.status_code == 409
                        nav.submit.assert_not_called()
                transfer = asyncio.create_task(sync.send("map_main"))
                await wait_until(transfer.done)
                await transfer
                await wait_until(lambda: backend.get_mission_status()["map_sync"]["versions"] == cache.versions)
                assert cache.versions == {"map_main": navigation_map("map_main")[1]}
                assert not cache.selected()
                await wait_until(lambda: (backend.get_latest_sensors() or {}).get("wifi_radio"))
                request = asyncio.create_task(sync.wifi(30, True))
                await wait_until(request.done)
                await request
                assert pi.radio.submit.call_args.args[0]["payload"] == {"nonce": "qa", "seconds": 30}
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
                await wait_until(lambda: not ros.stop_pending)
                await asyncio.to_thread(backend.stop)
                assert ros.publish_command("forward")
                await wait_until(lambda: safety.motion == "forward")
            else:
                # Cut the backend only after the Pi ACK, observable RUNNING state and
                # first motor command. Keep both local MQTT peers alive throughout.
                await wait_until(lambda: api.robot_mission("RC-001").get("state") == "RUNNING")
                from app.services.hardware.pi_sync import SyncError
                with pytest.raises(SyncError):
                    await sync.set_controller("wsl", sync.status()["epoch"])
                assert pi.controller == "pi"
                assert ros.publish_command("forward")
                await wait_until(lambda: safety.motion == "forward")
                brakes = safety.stop.call_count
                closing = asyncio.create_task(asyncio.to_thread(backend.stop))
                deadline = time.monotonic() + 6
                while not closing.done():
                    assert time.monotonic() < deadline
                    assert ros.publish_command("forward")
                    runner.tick()
                    await asyncio.sleep(.1)
                await closing
                assert not backend.get_mission_status()["online"]
                moves = safety.command.call_count
                # Longer than the motor watchdog and backend freshness window.
                until = time.monotonic() + 4
                while time.monotonic() < until:
                    runner.tick()
                    assert runner.latest["state"] == "RUNNING" and ros.connected
                    assert ros.publish_command("forward")
                    await asyncio.sleep(.1)
                    assert safety.motion == "forward" and safety.stop.call_count == brakes
                assert safety.command.call_count > moves
            nav.result.set_result("SUCCEEDED")
            await wait_until(lambda: safety.motion == "stop" and not ros.stop_pending)
            if route:
                for lap, index in [(1, 2), (2, 1), (2, 2)]:
                    assert runner.latest["progress"] == dict(lap=lap, point_index=index)
                    assert not ros.publish_command("forward")
                    nav.accept_goal()
                    runner.tick()
                    assert ros.publish_command("forward")
                    await wait_until(lambda: safety.motion == "forward")
                    nav.result.set_result("SUCCEEDED")
                    await wait_until(lambda: safety.motion == "stop" and not ros.stop_pending)
                assert nav.legs == [(0.0, 0.7, False), (0.7, 0.0, True)] * 2
            assert not ros.publish_command("forward")
            backend = BackendMQTTBridge(**cfg)
            monkeypatch.setattr(api, "mqtt_bridge", backend)
            assert backend.start()
            await wait_until(lambda: api.robot_mission("RC-001").get("online"))
            snapshot = api.robot_mission("RC-001")
            assert snapshot["state"] == "SUCCEEDED" and snapshot["mission_id"] == task.mission_id
            assert snapshot["endpoint_only"] is (not route)
            assert snapshot["follow_path_ready"] is route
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


def test_pi_map_sync_automatic_offline_retry_and_activation(tmp_path, monkeypatch):
    import asyncio
    import sys
    from pathlib import Path
    from ros2_configs.pi_maps import MapCache
    from ros2_configs.pi_mission import PiMission

    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "backend"))
    from app.services.hardware import pi_sync as service

    monkeypatch.setattr(service.settings, "PI_NAV_PROFILE", "qa")
    runtime = SimpleNamespace(runtime_dir=tmp_path, maps_dir=tmp_path / "maps")
    source = Path(__file__).parent / "maps"
    name = "qa_map"
    for folder in ("", "keepout", "speed"):
        for ext in ("yaml", "pgm"):
            target = runtime.maps_dir / folder / f"{name}.{ext}"
            target.parent.mkdir(exist_ok=True, parents=True)
            raw = (source / folder / f"map_main.{ext}").read_bytes()
            if ext == "yaml":
                raw = raw.replace(b"map_main.pgm", b"qa_map.pgm").replace(b"MAP_MAIN.pgm", b"qa_map.pgm")
            target.write_bytes(raw)
    link = Mock(robot_id="sim", connected=True)
    nav = FakeNav(link)
    nav.stationary = Mock(return_value=True)
    cache = MapCache(tmp_path / "pi")
    runner = PiMission(tmp_path / "missions.db", link, nav, "previous", "v1", maps=cache)
    bridge = Mock()
    state = dict(online=False, map_id="previous", map_version="v1", state="IDLE",
                 map_sync=dict(stationary=True, sync_session=runner.sync_session, versions={}))
    bridge.get_mission_status.return_value = state
    bridge.get_latest_sensors.return_value = {}
    bridge.publish_system_command.return_value = dict(ok=True, acked=True, ack=dict(ok=True))
    manager = service.PiSync(runtime, bridge)

    async def exercise():
        await manager.cycle()
        assert not bridge.publish_system_command.called
        state["online"] = True
        manager.preference(False)
        assert not service.PiSync(runtime, bridge).auto
        await manager.cycle()
        manager.preference(True)
        state["state"] = "RUNNING"
        await manager.cycle()
        assert not bridge.publish_system_command.called
        state["state"] = "IDLE"
        await manager.cycle()
        action, payload = bridge.publish_system_command.call_args.args
        assert action == "sync_map"
        msg = dict(cmd_id="1", robot_id="sim", action=action, ts=time.time(), payload=payload)
        runner.enqueue(msg)
        runner.tick()
        version = cache.versions[name]
        assert version == payload["map_version"] and cache.selected() is None
        state["map_sync"]["versions"] = dict(cache.versions)
        await manager.cycle()
        bridge.publish_system_command.assert_called_once()
        with pytest.raises(service.SyncError):
            await manager.wifi(60, False)
        await manager.send(name, activate=True, expected=version)
        action, data = bridge.publish_system_command.call_args.args
        assert action == "activate_map" and "files" not in data
        change = dict(msg, action=action, payload=data)
        nav.stationary.return_value = False
        runner.enqueue(change)
        runner.tick()
        assert cache.selected() is None
        nav.stationary.return_value = True
        runner.enqueue(dict(change, ts=time.time() - 40))
        runner.tick()
        assert cache.selected() is None
        runner.enqueue(change)
        runner.tick()
        assert MapCache(cache.root).selected()[:2] == (name, version)
        runner.enqueue(mission_message())
        runner.tick()
        nav.submit.assert_not_called()
        with pytest.raises(ValueError):
            cache.store(dict(payload, map_version="0" * 64))
        with pytest.raises(ValueError):
            cache.store(dict(payload, map_id="../qa_map"))
        with pytest.raises(ValueError):
            cache.store(dict(payload, files=payload["files"][:-1]))
        assert cache.selected()[:2] == (name, version)
        (cache.selected()[2] / "speed/qa_map.pgm").write_bytes(b"broken")
        with pytest.raises(ValueError):
            cache.selected()

    try:
        asyncio.run(exercise())
    finally:
        runner.close()


def test_wifi_pause_and_wsl_handoff_are_mutually_exclusive(tmp_path, monkeypatch):
    import pi_wifi_radio

    monkeypatch.setenv("HCROBOT_PI_NAV", "1")
    pi = PiMQTTBridge(safety=Mock(motion="stop"), broker_host="127.0.0.1")
    pi.radio = pi_wifi_radio.WifiRadio(tmp_path / "marker")
    pi._publish_ack = Mock()
    # Hold the worker before it arms the timer. Never run NetworkManager in tests.
    worker = Mock()
    monkeypatch.setattr(pi_wifi_radio, "threading", SimpleNamespace(Thread=worker))
    msg = dict(cmd_id="wifi", action="wifi_radio", robot_id=pi.robot_id, ts=time.time(),
               payload=dict(seconds=30, nonce=pi.radio.nonce))
    pi._on_message(None, None, SimpleNamespace(topic=pi.topic("cmd/wifi"), retain=False,
                                             payload=json.dumps(msg).encode()))
    worker.return_value.start.assert_called_once()
    switch = dict(command="set_controller", robot_id=pi.robot_id, ts=time.time(),
                  controller="wsl", session=pi.nav_session, epoch=pi.controller_epoch)
    assert pi._receive_motion(switch, False, nav=True) == (False, "busy")
    assert pi.controller == "pi"


def test_wsl_refuses_delayed_wifi_pause_but_allows_restore(monkeypatch):
    monkeypatch.setenv("HCROBOT_PI_NAV", "1")
    pi = PiMQTTBridge(safety=Mock(motion="stop"), broker_host="127.0.0.1")
    pi.controller = "wsl"
    pi.radio = Mock()
    pi._publish_ack = Mock()

    def send(seconds):
        msg = dict(cmd_id="wifi", action="wifi_radio", robot_id=pi.robot_id, ts=time.time(),
                   payload=dict(seconds=seconds, nonce="fresh"))
        pi._on_message(None, None, SimpleNamespace(topic=pi.topic("cmd/wifi"), retain=False,
                                                 payload=json.dumps(msg).encode()))

    send(30)
    pi.radio.submit.assert_not_called()
    pi._publish_ack.assert_called_once_with("wifi", False, "controller_changed")
    send(0)
    pi.radio.submit.assert_called_once()


def test_pi_wifi_timer_must_be_armed_first(tmp_path, monkeypatch):
    import pi_wifi_radio
    radio = pi_wifi_radio.WifiRadio(tmp_path / "marker")
    calls = []
    def command(*args):
        calls.append(args)
        if args[0].endswith("systemd-run"):
            raise OSError("systemd unavailable")
        return "enabled"
    monkeypatch.setattr(pi_wifi_radio, "run", command)
    ack, stopped = Mock(), Mock()
    stopped.wait.return_value = False
    radio.lock.acquire()
    radio.apply(30, ack, stopped)
    ack.assert_called_once_with(False, "wifi_timer_failed")
    assert not any(args[-1] == "off" for args in calls)
    calls.clear()
    def success(*args):
        calls.append(args)
        return "disabled" if any(a[-1] == "off" for a in calls) else "enabled"
    monkeypatch.setattr(pi_wifi_radio, "run", success)
    radio.lock.acquire()
    radio.apply(60, ack, stopped)
    assert calls[1][0].endswith("systemd-run") and calls[1][-1] == "on"
    assert calls[2][-1] == "off"
    assert radio.enabled is False and radio.marker.exists()
    assert radio.pause_active
    monkeypatch.setattr(pi_wifi_radio, "run", lambda *args: "enabled")
    radio.lock.acquire()
    radio.apply(0, ack, stopped)
    assert not radio.pause_active and not radio.marker.exists()
    assert ack.call_args.args == (True, "wifi_on")
    for change in (dict(nonce="reused"), dict(seconds=0.5), dict(seconds=600)):
        radio.submit(dict(ts=time.time(), payload={**dict(nonce=radio.nonce, seconds=30), **change}), ack, threading.Event())
        assert ack.call_args.args[0] is False


def _live_lidar():
    from scripts.lidar_service import RPLidarSLAMCore
    from ultrasonic_serial import SensorSnapshot
    core = RPLidarSLAMCore(port="mock")
    core.is_running = True
    core.last_scan_time = time.time()
    core.last_scan_points = 180
    core.esp32_reader = Mock()
    core.esp32_reader.latest.return_value = SensorSnapshot(
        dict(front=150., rear=150., left=150., right=150.), time.monotonic(), "mock", 1,
        encoders={f"m{i}": {"ticks": 0} for i in range(1, 5)})
    return core


def test_estop_during_reverse_never_turns_or_resumes(monkeypatch, tmp_path):
    import asyncio
    from scripts import lidar_service
    core = _live_lidar()
    monkeypatch.setattr(lidar_service, "slam_core", core)
    reversing = threading.Event()
    core.safety = Mock(motion="stop", speed=35)
    core.safety.command.side_effect = lambda cmd: reversing.set() or True
    marker = tmp_path / "latch"
    pi = PiMQTTBridge(safety=core.safety, on_halt=core.cancel_motion, estop_path=marker)
    core.mqtt_bridge = pi
    pi._publish_ack = Mock()
    pi._client = Mock()

    def loopback(topic, payload, **kwargs):
        pi._on_message(None, None, SimpleNamespace(topic=topic, payload=payload.encode(), retain=False))
        return SimpleNamespace(rc=0)

    pi._client.publish.side_effect = loopback
    core._fused_side_distances_m = lambda: dict(front=.2, rear=2., left=2., right=1.)
    core.active_goal = {"x": 2., "y": 0.}
    core.nav_path = [(2., 0.)]
    assert core._start_job(core._navigation_loop, "NAVIGATING")
    try:
        assert reversing.wait(1)
        response = asyncio.run(lidar_service.emergency_stop())
        assert response["emergency_stopped"] and marker.exists()
        core._motion_thread.join(.6)
        assert not core._motion_thread.is_alive()
        core.safety.command.assert_called_once_with("backward")
        assert core.status == "EMERGENCY_STOPPED" and not core.start_exploration()
        assert pi._receive_motion({"command": "stop"}, False)[0]
        assert not pi._receive_motion(build_motion_payload("forward"), False)[0]
        assert not pi.local_command("left")
        restarted = PiMQTTBridge(safety=Mock(), estop_path=marker)
        assert restarted.emergency_stopped
        stale = dict(build_motion_payload("reset_emergency_stop"), estop_id=pi._estop_id)
        assert not restarted._receive_motion(stale, False)[0]
        reset = dict(stale, estop_id=restarted._estop_id)
        assert not restarted._receive_motion(reset, True)[0]
        assert restarted._receive_motion(reset, False)[0]
        assert not marker.exists()
        assert not restarted._receive_motion(build_motion_payload("left", ts=reset["ts"]), False)[0]
    finally:
        core.cancel_motion()
        core._motion_thread.join(1)


def test_no_fake_pose_or_completed_workflow_when_blocked(monkeypatch, tmp_path):
    from scripts import lidar_service
    core = _live_lidar()
    core.mqtt_bridge = Mock()
    core.mqtt_bridge.publish_motion.side_effect = lambda cmd, *a, **kw: cmd == "stop"
    original = (core.robot_x, core.robot_y, core.robot_yaw)
    core.active_goal = {"x": 2., "y": 0.}
    core.nav_path = [(2., 0.)]
    core.is_navigating = True
    core._fused_side_distances_m = lambda: dict(front=2., rear=2., left=2., right=2.)
    core._run_job(core._navigation_loop)
    assert core.status == "MOTION_FAILED"
    assert original == (core.robot_x, core.robot_y, core.robot_yaw)
    assert not core.is_navigating
    monkeypatch.setattr(lidar_service, "WORKFLOWS_DIR", str(tmp_path))
    path = tmp_path / "move.json"
    steps = [{"action": "navigate", "x": 2., "y": 0.}, {"action": "return_home"}]
    path.write_text(json.dumps({"steps": steps}))
    assert core.execute_workflow("move")
    core._motion_thread.join(1)
    assert core.workflow_progress["status"] == "FAILED"
    assert core.workflow_progress["current_step"] == 1
    path.write_text(json.dumps({"steps": [{"action": "return_home"}]}))
    assert core.execute_workflow("move")
    core._motion_thread.join(1)
    assert core.workflow_progress["status"] == "COMPLETED"
    core.esp32_reader.latest.return_value = None
    assert not core.navigate_to(2., 0.)["ok"]
    assert core.execute_workflow("move")
    core._motion_thread.join(1)
    assert core.workflow_progress["status"] == "FAILED"
    path.write_text(json.dumps({"steps": [{"action": "wait", "wait_sec": 10}]}))
    assert core.execute_workflow("move")
    assert not core.start_exploration()
    core.stop_workflow()
    core._motion_thread.join(.5)
    assert core.workflow_progress["status"] == "STOPPED"
    assert not core._motion_thread.is_alive()


def test_motor_switches_from_differential_to_discrete_and_refuses_missing_esp32():
    from motor_controller import MotorController
    from obstacle_safety import ObstacleSafetyController
    reader = _live_lidar().esp32_reader
    motor = MotorController(force_mock=True, default_speed=30)
    safety = ObstacleSafetyController(motor, reader)
    try:
        assert safety.drive(35, 43) and motor.motion == "drive"
        assert safety.command("forward") and motor.motion == "forward"
        pi = PiMQTTBridge(safety=safety)
        safety.set_speed(75)
        payload = dict(build_motion_payload("forward", speed=30), source="nav2")
        assert pi._receive_motion(payload, False)[0]
        assert motor.speed == 30 and motor.motion == "forward"
        assert pi.local_command("left")
        assert not pi._receive_motion(dict(payload, ts=time.time()), False)[0]
        assert motor.motion == "left"
        assert pi.local_command("stop")
        assert not pi._receive_motion(dict(payload, ts=time.time()), False)[0]
        assert motor.motion == "stop"
        safety.sensor_reader = None
        safety.ignored_sensors = {"front"}
        assert not safety.command("forward") and motor.motion == "stop"
        assert not safety.drive(35, 40) and motor.motion == "stop"
    finally:
        motor.cleanup()


def test_stop_needs_matching_positive_ack_and_retries_after_disconnect():
    ros = Ros2MqttMotionClient(broker_host="localhost")
    assert not ros.publish_command("stop")
    ros._stop_deadline = 0
    assert ros.stop_retry_due
    ros._client = Mock()
    ros._client.publish.return_value.rc = 0
    ros._on_connect(ros._client, None, {}, 0)
    assert ros.publish_command("stop")
    for cmd_id, ok, retain in [("another", True, False), (ros._stop_id, True, True),
                               (ros._stop_id, False, False), (ros._stop_id, True, False)]:
        msg = SimpleNamespace(topic=ros.topic("ack"), retain=retain,
                              payload=json.dumps({"cmd_id": cmd_id, "ok": ok}))
        ros._on_message(None, None, msg)
        ros._stop_deadline = 0
        assert ros.stop_retry_due == (cmd_id == "another" or retain or not ok)


def test_exploration_stop_verifies_wsl_and_pi(monkeypatch, tmp_path):
    import sys
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
    from app.services.hardware import ros2_runtime_service as runtime
    from app.services.hardware.mqtt_bridge import mqtt_bridge
    service = runtime.Ros2RuntimeService(project_root=tmp_path)
    monkeypatch.setattr(service, "_spawn", Mock(return_value=1))
    service.start_exploration("demo", auto_save=False)
    request = service.runtime_dir / "explore-request"
    assert request.read_text() == service._spawn.call_args.kwargs["env"]["HCROBOT_EXPLORE_ID"]
    run = Mock(side_effect=OSError("no WSL"))
    monkeypatch.setattr(runtime.subprocess, "run", run)
    send = Mock(return_value={"ok": True, "acked": True, "ack": {"ok": False}})
    monkeypatch.setattr(mqtt_bridge, "publish_motion_command", send)
    result = service.stop_exploration("sim")
    assert run.call_args.args[0][3:6] == ["--exec", "bash", "-lc"]
    assert send.call_count == 4
    assert request.read_text() == "cancelled"
    assert result["status"] == "STOP_UNCONFIRMED" and not result["motor_acknowledged"]
    assert not result["nav_stopped"] and service._last_mode == "EXPLORING"
    send.return_value = {"ok": True, "acked": True, "ack": {"ok": True}}
    assert service.stop_exploration()["status"] == "STOP_UNCONFIRMED"
    run.side_effect = None
    run.return_value.returncode = 1
    result = service.stop_exploration()
    assert result["status"] == "STOP_UNCONFIRMED" and not result["nav_stopped"]
    assert result["motor_acknowledged"]
    run.return_value.returncode = 0
    send.return_value = {"ok": True, "acked": False}
    assert service.stop_exploration()["status"] == "STOP_UNCONFIRMED"
    send.return_value = {"ok": True, "acked": True, "ack": {"ok": True}}
    assert service.stop_exploration()["status"] == "STOPPED"

def test_backend_only_accepts_ack_from_command_target(monkeypatch):
    import sys
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
    from app.services.hardware.mqtt_bridge import BackendMQTTBridge
    backend = BackendMQTTBridge(robot_id="sim")
    event = threading.Event()
    backend._pending_acks["stop1"] = (event, time.monotonic(), "sim")
    payload = json.dumps({"cmd_id": "stop1", "ok": True}).encode()
    for rid, retained in (("wrong", False), ("sim", True), ("sim", False)):
        msg = SimpleNamespace(topic=backend.topic("ack", robot_id=rid), payload=payload, retain=retained)
        backend._on_message(None, None, msg)
        assert event.is_set() == (rid == "sim" and not retained)
    send = Mock(return_value={"ok": True, "acked": True, "ack": {"ok": True}})
    monkeypatch.setattr(backend, "publish_motion_command", send)
    assert not backend.publish_confirmed_motion("emergency_stop")["ok"]
    assert send.call_count == 2


@pytest.mark.parametrize("laptop_ahead", [1.428, -1.428])
def test_pi_clock_probe_corrects_new_admin_commands_only(monkeypatch, laptop_ahead):
    """Exercise the actual Pi request, ACK, motion and brake paths without a broker."""
    import sys
    from pathlib import Path
    import mqtt_bridge as pi_module
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
    from app.services.hardware import command_clock, mqtt_bridge as backend_module

    t = SimpleNamespace(now=100., ahead=laptop_ahead)
    laptop = SimpleNamespace(time=lambda: 1000+t.now+t.ahead,
                             monotonic=lambda: t.now, perf_counter=lambda: t.now)
    monkeypatch.setattr(backend_module, "time", laptop)
    monkeypatch.setattr(command_clock, "time", laptop)
    monkeypatch.setattr(pi_module, "time", SimpleNamespace(time=lambda: 1000+t.now, monotonic=lambda: t.now))
    backend = backend_module.BackendMQTTBridge(robot_id="sim")
    safety = Mock(motion="stop", speed=30)
    safety.status.return_value = {"motion": "stop"}
    pi = PiMQTTBridge(robot_id="sim", safety=safety, pose_provider=lambda: {})
    backend._client, pi._client = Mock(), Mock()
    pi._client.publish.return_value.rc = backend._client.publish.return_value.rc = 0
    backend._broker_connected = pi._connected = True

    def send(topic, data, retained=False):
        backend._on_message(backend._client, None, SimpleNamespace(
            topic=topic, payload=json.dumps(data).encode(), retain=retained))

    def last_publish():
        call = backend._client.publish.call_args
        assert not call.kwargs["retain"]
        return json.loads(call.args[1])

    def probe():
        send(pi.topic("telemetry/sensors"), pi._build_sensor_telemetry())
        body = last_publish()
        assert body["action"] == "clock_probe"
        t.now += .006
        pi._on_message(None, None, SimpleNamespace(topic=pi.topic("cmd/system"),
                       payload=json.dumps(body).encode(), retain=False))
        ack = json.loads(pi._client.publish.call_args.args[1])
        assert ack["ok"] and ack["cmd_id"] == body["cmd_id"]
        t.now += .008
        return ack

    ack = probe()
    send(pi.topic("ack"), ack)
    assert backend.publish_motion_command("forward")["reason"] == "clock_sync_pending"
    assert backend.publish_motion_command("stop")["ok"]
    assert backend.publish_motion_command("emergency_stop")["ok"]
    t.now += .6
    ack = probe()
    for topic, data, retained in [
        (pi.topic("ack"), ack, True), ("hcrobot/other/ack", ack, False),
        (pi.topic("ack"), dict(ack, robot_id="other"), False),
        (pi.topic("ack"), dict(ack, cmd_id="clock-foreign"), False),
        (pi.topic("ack"), dict(ack, ok=False), False),
    ]:
        send(topic, data, retained)
        assert backend.get_status()["command_clock_pending"]
    send(pi.topic("ack"), ack)
    state = backend.get_status()
    assert not state["command_clock_pending"] and state["acks_received"] == 0
    assert state["last_ack_rtt_ms"] is None and not backend._pending_acks
    assert -15 < state["command_clock_offset_ms"] + laptop_ahead * 1000 <= 0
    safety.command.assert_not_called()
    for action in ("set_eco_mode", "set_wifi_adapter"):
        assert backend.publish_system_command(action, wait_ack_sec=0)["ok"]
        assert 0 <= 1000+t.now-last_publish()["ts"] < .015
    t.ahead = 0  # Windows adjusted while running: no jump in the Pi time base.
    for command in ("w", "s", "a", "d"):
        t.now += .1
        assert backend.publish_motion_command(command, robot_id="RC-001")["ok"]
        body = last_publish()
        assert body["robot_id"] == "sim" and 0 <= 1000+t.now-body["ts"] < .015
        assert not pi._receive_motion(body, True)[0]
        assert pi._receive_motion(body, False)[0]
        assert not pi._receive_motion(body, False)[0]
        assert pi._receive_motion({"command": "stop"}, False)[0]
    assert safety.command.call_count == 4
    assert backend.publish_motion_command("w")["ok"]
    queued = last_publish()
    t.now += .8
    assert pi._receive_motion(queued, False) == (False, "stale_or_retained_motion")
    t.now += 3
    assert backend.publish_motion_command("w")["reason"] == "clock_sync_pending"
    assert backend.publish_motion_command("stop")["ok"]
    send(pi.topic("ack"), probe())
    t.now += .6
    send(pi.topic("ack"), probe())
    assert not backend.get_status()["command_clock_pending"]
    backend._on_disconnect(None, None)
    assert backend.get_status()["command_clock_pending"]
    assert not backend.publish_motion_command("w")["ok"]
    # Reconnecting a different robot must not route "sim" commands to it.
    backend._broker_connected = True
    send("hcrobot/other/status", {"robot_id": "other", "online": True})
    backend._client.publish.reset_mock()
    assert not backend.publish_motion_command("w", robot_id="sim")["ok"]
    backend._client.publish.assert_not_called()
    send(pi.topic("status"), {"robot_id": "sim", "online": True})
    assert backend.publish_motion_command("w", robot_id="sim")["reason"] == "clock_sync_pending"
    send(pi.topic("ack"), probe())
    t.now += .6
    send(pi.topic("ack"), probe())
    assert backend.publish_motion_command("w", robot_id="sim")["ok"]
    assert last_publish()["robot_id"] == "sim"


def test_clock_probes_reject_delays_outliers_and_stale_estimates(monkeypatch):
    import sys
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
    from app.services.hardware import command_clock

    clock = command_clock.CommandClock()
    assert clock.timestamp(0., 100.) == 100.  # no clock capability on older Pis
    for i, (delay, value) in enumerate([
        (.4, 100.), (.02, float("nan")), (.02, True), (.02, 99999.),
        (.014, 104.), (.014, 106.), (.014, 106.), (.014, 107.),
    ]):
        wall = 101.428+i
        monkeypatch.setattr(command_clock, "time", SimpleNamespace(time=lambda: wall))
        key = clock.observe(100.+i, i)
        assert key
        clock.acknowledge(key, value, i+delay)
        if i < 7:
            assert clock.timestamp(i+delay, wall) is None
    assert 107.9 < clock.timestamp(8., 109.428) <= 108.
    for i in range(8, 21):
        clock.observe(100.+i, i)  # probes with no responses
    assert clock.timestamp(20., 121.428) is None


def test_brake_failure_blocks_commands_and_retries_at_pi():
    safety = Mock(motion="forward")
    safety.stop.side_effect = [RuntimeError("GPIO unavailable"), None]
    pi = PiMQTTBridge(safety=safety)
    assert not pi.emergency_stop()
    assert pi.emergency_stopped and pi._stop_failed
    assert not pi.local_command("forward")
    assert not pi.enforce()
    assert safety.stop.call_count == 2 and not pi._stop_failed
    assert not pi._receive_motion(build_motion_payload("drive:35:35"), False)[0]
    assert pi.emergency_stopped

def test_same_timestamp_never_revives_queued_command(monkeypatch):
    pi = PiMQTTBridge(safety=Mock(motion="stop", speed=30))
    monkeypatch.setattr(time, "time", lambda: 1000.)
    pi._client = Mock()
    pi._publish_ack = Mock()

    def delayed_delivery(topic, body, **kwargs):
        pi.brake_local()
        pi._on_message(None, None, SimpleNamespace(topic=topic, payload=body.encode(), retain=False))
        return SimpleNamespace(rc=0)

    pi._client.publish.side_effect = delayed_delivery
    assert not pi.publish_motion("forward", 30, source="pi_nav")
    assert not pi._receive_motion(build_motion_payload("forward"), False)[0]
    pi.safety.command.assert_not_called()

    def after_brake(topic, body, **kwargs):
        msg = SimpleNamespace(topic=topic, payload=body.encode(), retain=False)
        pi._on_message(None, None, msg)
        pi._on_message(None, None, msg)
        return SimpleNamespace(rc=0)

    pi._client.publish.side_effect = after_brake
    assert pi.publish_motion("backward", 30, source="pi_nav")
    pi.safety.command.assert_called_once_with("backward")

def test_cancel_while_planning_cannot_start_a_late_goal():
    core = _live_lidar()
    core.safety = Mock()

    def plan(x, y):
        core.stop_navigation()
        return [(x, y)], "planned"

    core.plan_route = plan
    assert not core.navigate_to(1., 0.)["ok"]
    assert core._motion_thread is None
    core.safety.stop.assert_called_once()


def test_weak_wifi_rejects_delayed_moves_but_brakes_even_on_expired_stop(monkeypatch):
    monkeypatch.setenv("HCROBOT_MQTT_CMD_TIMEOUT", "1")
    monkeypatch.setenv("HCROBOT_MQTT_MAX_MOTION_AGE", "0.5")
    pi = PiMQTTBridge(safety=Mock(motion="stop"))
    monkeypatch.setattr(time, "time", lambda: 1000.)
    for command in ("forward", "drive:35:35", "speed:65"):
        assert not pi._receive_motion(build_motion_payload(command, ts=999.2), False)[0]
    pi.safety.command.assert_not_called()
    pi.safety.drive.assert_not_called()
    pi.safety.set_speed.assert_not_called()
    assert pi._receive_motion(build_motion_payload("stop", ts=950.), False)[0]
    pi.safety.stop.assert_called_once()
    assert pi._receive_motion(build_motion_payload("emergency_stop", ts=950.), False)[0]
    assert pi.emergency_stopped


def test_weak_wifi_transit_counts_against_watchdog(monkeypatch):
    import mqtt_bridge as module
    monkeypatch.setenv("HCROBOT_MQTT_CMD_TIMEOUT", "1")
    monkeypatch.setenv("HCROBOT_MQTT_MAX_MOTION_AGE", "0.5")
    for command in ("forward", "drive:35:35"):
        pi = PiMQTTBridge(safety=Mock(motion="stop"))
        monkeypatch.setattr(module, "time", SimpleNamespace(time=lambda: 1000., monotonic=lambda: 8.))
        assert pi._receive_motion(build_motion_payload(command, ts=999.7), False)[0]
        assert not pi._watchdog.should_stop(8.6)
        assert pi._watchdog.should_stop(8.71)


def test_weak_wifi_cannot_restart_with_pre_timeout_command(monkeypatch):
    import mqtt_bridge as module
    monkeypatch.setenv("HCROBOT_MQTT_CMD_TIMEOUT", "1")
    monkeypatch.setenv("HCROBOT_MQTT_MAX_MOTION_AGE", "0.5")
    for timer_first in (False, True):
        pi = PiMQTTBridge(safety=Mock(motion="stop"))
        now = 1000.
        monkeypatch.setattr(module, "time", SimpleNamespace(time=lambda: now, monotonic=lambda: now))
        assert pi._receive_motion(build_motion_payload("forward", ts=now), False)[0]
        now += 1.02
        if timer_first:
            assert pi._watchdog.should_stop(now)
            pi._brake_on_timeout()
        now += .02
        assert not pi._receive_motion(build_motion_payload("forward", ts=1000.9), False)[0]
        assert not pi._receive_motion(build_motion_payload("left", ts=1001.1), False)[0]
        pi.safety.command.assert_called_once_with("forward")
        pi.safety.stop.assert_called_once()
        now += .30
        assert pi._receive_motion(build_motion_payload("right", ts=now), False)[0]


def test_weak_link_limits_pwm_and_can_only_restore_speed_after_stop(monkeypatch):
    import mqtt_bridge as module
    now = 1000.
    monkeypatch.setenv("HCROBOT_MQTT_WEAK_PWM", "35")
    monkeypatch.setenv("HCROBOT_MQTT_CMD_TIMEOUT", "1")
    monkeypatch.setenv("HCROBOT_MQTT_MAX_MOTION_AGE", "0.5")
    monkeypatch.setattr(module, "time", SimpleNamespace(time=lambda: now, monotonic=lambda: now))
    motor = Mock(motion="stop", speed=75)
    motor.status.return_value = {}
    motor.set_speed.side_effect = lambda n: setattr(motor, "speed", n)
    pi = PiMQTTBridge(safety=motor, pose_provider=lambda: {})

    def send(cmd, age=.02):
        return pi._receive_motion(dict(build_motion_payload(cmd, speed=75, ts=now-age), source="admin"), False)

    assert pi._telemetry_intervals() == (.15, .5, 2.)
    assert send("forward", .41)[0]
    assert motor.speed == 35 and pi._telemetry_intervals() == (.30, 1., 4.)
    now += .1
    assert send("drive:80:-40") == (True, "drive:35:-18")
    motor.drive.assert_called_once_with(35, -18)
    now += .1
    assert send("drive:-1:100") == (True, "drive:-1:35")
    now += .1
    assert send("speed:75") == (True, "speed:35")
    for i in range(55):
        now += .1
        assert send("forward")[0]
        assert motor.speed == 35
        if i < 40:
            assert pi._link.weak
    link = pi._build_sensor_telemetry()["link"]
    assert not link["weak"] and link["pwm_limit"] == 35 and link["age_ms"] == 20
    assert pi._telemetry_intervals() == (.15, .5, 2.)
    assert send("stop")[0]
    now += .1
    assert send("forward")[0] and motor.speed == 75
    assert pi._build_sensor_telemetry()["link"]["pwm_limit"] is None


def test_weak_link_rtt_samples_and_disconnect_barrier(monkeypatch):
    import mqtt_bridge as module
    now = 1000.
    monkeypatch.delenv("HCROBOT_MQTT_WEAK_PWM", raising=False)
    monkeypatch.setattr(module, "time", SimpleNamespace(time=lambda: now, monotonic=lambda: now))
    pi = PiMQTTBridge(safety=Mock(motion="stop", speed=60))
    for i in range(2):
        now += .1
        body = dict(build_motion_payload("forward", speed=60, ts=now), ack_rtt_ms=460)
        assert pi._receive_motion(body, False)[0]
        assert pi._link.weak == (i == 1)
    pi.safety.set_speed.assert_called_once_with(40)
    pi._connected = True
    pi._on_disconnect(None, None, 1)
    info = pi._link.snapshot(now, 40)
    assert info["disconnects"] == 1 and info["last_event"]["reason"] == "disconnect"
    assert not pi._receive_motion(build_motion_payload("forward", ts=now+.1), False)[0]
    assert pi._receive_motion(build_motion_payload("stop", ts=now-10), False)[0]


def test_ros2_rtt_is_recent_matched_and_bounded(monkeypatch):
    from ros2_configs import ros2_mqtt_cmd as module
    now = 1000.
    monkeypatch.setattr(module, "time", SimpleNamespace(time=lambda: now, monotonic=lambda: now))
    ros = Ros2MqttMotionClient(broker_host="localhost")
    ros._client = Mock()
    ros._client.publish.return_value.rc = 0
    ros._connected = True

    def publish():
        assert ros.publish_command("forward")
        return json.loads(ros._client.publish.call_args.args[1])

    first = publish()
    msg = SimpleNamespace(topic=ros.topic("ack"), retain=False, payload=json.dumps({"cmd_id": first["cmd_id"], "ok": True}))
    now += .425
    ros._on_message(None, None, msg)
    assert publish()["ack_rtt_ms"] == 425
    now += 2.1
    ros._on_message(None, None, msg)
    assert "ack_rtt_ms" not in publish()
    now += .85
    lost = publish()
    assert lost["ack_timed_out"] is True
    pi = PiMQTTBridge(safety=Mock(motion="stop", speed=60))
    assert pi._receive_motion(dict(lost, ts=time.time()), False)[0]
    assert pi._link.weak
    for _ in range(70):
        publish()
    assert len(ros._sent_at) <= 32
    ros._on_disconnect(None, None)
    assert not ros._sent_at and ros._ack_rtt_ms is None


def test_backend_link_trace_ack_timeout_and_expiry():
    import sys
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
    from app.services.hardware.mqtt_bridge import BackendMQTTBridge
    backend = BackendMQTTBridge(robot_id="sim")
    backend._client = Mock()
    backend._client.publish.return_value.rc = 0
    backend._broker_connected = True
    link = {"weak": True, "dropped": 1, "timeouts": 3, "last_event": {"id": 4, "reason": "watchdog", "ts": time.time()}}
    msg = SimpleNamespace(topic=backend.topic("telemetry/sensors"), payload=json.dumps({"link": link}).encode(), retain=False)
    backend._on_message(None, None, msg)
    backend._on_message(None, None, msg)
    assert len([e for e in backend._trace_events if e["stage"] == "motion_link"]) == 1
    assert backend.get_status()["motion_link"] == link
    state = backend._robots["sim"]
    # A 1 ms timeout can fall within one Windows GetTickCount64 tick.
    # Model the previous successful ACK as an earlier event.
    state.last_ack_at = time.monotonic() - 0.1
    state.last_ack_rtt_ms = 421
    result = backend.publish_motion_command("forward", wait_ack_sec=.001)
    assert not result["acked"] and backend.get_status()["ack_timeouts"] == 1
    assert json.loads(backend._client.publish.call_args.args[1])["ack_rtt_ms"] == 421
    assert backend.get_status()["ack_timed_out"]
    assert backend.publish_motion_command("emergency_status")["ok"]
    timeout_body = json.loads(backend._client.publish.call_args.args[1])
    assert timeout_body["ack_timed_out"] and "ack_rtt_ms" not in timeout_body
    state.latest_sensors_at -= 4
    state.last_ack_at -= 16
    state.last_ack_timeout_at -= 16
    assert not backend.get_status()["ack_timed_out"]
    assert backend.get_status()["motion_link"] is None
    assert backend.publish_motion_command("stop")["ok"]
    assert "ack_rtt_ms" not in json.loads(backend._client.publish.call_args.args[1])
    backend._on_disconnect(None, None)
    assert backend.get_status()["last_ack_rtt_ms"] is None


def test_camera_ignores_invalid_link_data_and_limits_on_loss(monkeypatch):
    import pi_mqtt as module
    now = 1000.
    monkeypatch.setattr(module, "time", SimpleNamespace(time=lambda: now, monotonic=lambda: now))
    camera = module.PiServiceClient("camera", module.broker_settings({}))

    def receive(weak, ts, retained=False):
        msg = SimpleNamespace(topic=camera.topic("telemetry/sensors"), retain=retained,
                              payload=json.dumps({"ts": ts, "link": {"weak": weak}}))
        camera._on_message(None, None, msg)

    receive(True, now, True)
    receive("true", now)
    receive(True, now-5)
    assert not camera.video_limited
    receive(True, now)
    receive(False, now-1)
    assert camera.video_limited
    now += 1
    receive(False, now)
    assert not camera.video_limited
    now += 4.1
    assert camera.video_limited
    receive(False, now)
    assert not camera.video_limited


def test_weak_wifi_mjpeg_reduces_remote_video_only():
    import pytest
    cv2 = pytest.importorskip("cv2")
    import numpy as np
    from scripts.camera_stream import CameraBroadcaster
    camera = CameraBroadcaster()
    camera._link_client = SimpleNamespace(video_limited=True)
    raw = np.random.default_rng(123).integers(0, 256, (480, 640, 3), dtype=np.uint8)
    original = cv2.imencode(".jpg", raw, [cv2.IMWRITE_JPEG_QUALITY, 78])[1].tobytes()
    camera._current_frame = original
    camera._current_raw_frame = raw
    camera._frame_seq = 1
    jpeg, seq = camera.get_frame_with_seq()
    assert cv2.imdecode(np.frombuffer(jpeg, np.uint8), 1).shape == (318, 424, 3)
    assert len(jpeg) < len(original) and camera.stream_quality == 50
    assert camera.stream_fps == 8 and camera.stream_delay(True, time.monotonic()) > 0
    assert camera.stream_delay(False, time.monotonic()) == 0
    assert camera.get_frame_with_seq(remote=False) == (original, seq)
    assert camera.get_frame() == original and camera.get_raw_frame() is raw
    camera.eco = SimpleNamespace(active=True)
    eco, _ = camera.get_frame_with_seq()
    assert cv2.imdecode(np.frombuffer(eco, np.uint8), 1).shape == (240, 320, 3)
    assert camera.stream_fps == 5 and camera.get_frame_with_seq(remote=False) == (original, seq)
    camera.eco.active = False
    camera._link_client.video_limited = False
    assert camera.get_frame_with_seq() == (original, seq)
    assert camera.stream_fps == 15 and camera.stream_quality == 78


def test_webrtc_changes_resolution_and_pacing_without_restarting():
    import asyncio
    import pytest
    np = pytest.importorskip("numpy")
    from scripts import camera_stream
    if not camera_stream.WEBRTC_AVAILABLE:
        pytest.skip("optional aiortc video stack unavailable")

    async def receive():
        camera = camera_stream.CameraBroadcaster()
        camera._link_client = SimpleNamespace(video_limited=False)
        camera._current_raw_frame = np.zeros((480, 640, 3), dtype=np.uint8)
        track = camera_stream.RobotVideoTrack(camera)
        try:
            first = await track.recv()
            camera._link_client.video_limited = True
            weak = await track.recv()
            camera.eco = SimpleNamespace(active=True)
            eco = await track.recv()
            assert (eco.width, eco.height) == (320, 240)
            assert eco.pts - weak.pts >= 90000 // 5
            camera.eco.active = False
            camera._link_client.video_limited = False
            recovered = await track.recv()
            assert first.width == recovered.width == 640 and weak.width == 424
            assert weak.pts - first.pts >= 90000 // 8
            assert recovered.pts - weak.pts >= 90000 // 15
        finally:
            track.stop()

    asyncio.run(receive())


def test_pi_escort_offline_result_survives_restart(tmp_path):
    from ros2_configs.pi_mission import PiMission
    link = Mock(robot_id="sim", connected=True, nav_session=None)
    nav = FakeNav(link)
    path = tmp_path / "local.db"
    runner = PiMission(path, link, nav, "map_main", "v1")
    msg = mission_message()
    runner.enqueue(msg)
    runner.tick()
    nav.accept_goal()
    runner.tick()
    # External uplink is absent. Local broker remains connected.
    nav.result.set_result("SUCCEEDED")
    runner.tick()
    finished = runner.latest["updated"]
    runner.close()
    restored = PiMission(path, link, nav, "map_main", "v1")
    link.publish_event.reset_mock()
    restored.enqueue(dict(msg, action="mission_lookup", cmd_id="query"))
    restored.tick()
    ack = next(c.args[1] for c in link.publish_event.call_args_list if c.args[0] == "ack")
    assert ack["record"]["state"] == "SUCCEEDED"
    assert ack["record"]["updated"] == finished
    nav.submit.assert_called_once()
    restored.close()
