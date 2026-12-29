"""No network or GPIO. Drive the real mission queue and motor arbitration with fake navigation."""
import time
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from mqtt_bridge import PiMQTTBridge
from mqtt_motion_test import FakeNav
from ros2_configs.pi_mission import PiMission


@pytest.mark.parametrize("fault", ["none", "stop", "manual", "off_route", "stale", "cancel",
                                   "no_localization", "reconnected", "late_stop", "map"])
def test_route_transfer(tmp_path, monkeypatch, fault):
    monkeypatch.setenv("HCROBOT_PI_NAV", "1")
    motor = PiMQTTBridge(safety=Mock(motion="stop", speed=30))
    motor.controller = "wsl"
    link = Mock(robot_id=motor.robot_id, connected=True, nav_session=None)
    nav = FakeNav(link)
    nav.stationary = lambda now: True
    nav.node = SimpleNamespace(pi_status={}, measured_vx=0, measured_wz=0)
    nav.pose = [1.45, .02, 0]
    runner = PiMission(tmp_path / "state.db", link, nav, "office", "v1")

    def telemetry():
        nav.session, nav.controller, nav.controller_epoch = motor.nav_session, motor.controller, motor.controller_epoch
        nav.node.pi_status = {key: value[0] for key, value in [
            ("route_transfer", motor._route_transfer), ("route_timeout", motor._route_timeout)] if value}
        nav.node.pi_status["route_standby"] = True

    def dispatch(action, **kwargs):
        runner.enqueue(dict(cmd_id="test", action=action, robot_id=link.robot_id, ts=time.time(),
                            payload=dict(mission_id="a"*32, **kwargs)))
        runner.tick()

    telemetry()
    dispatch("standby_begin", map_id="office", map_version="wrong" if fault == "map" else "v1",
             route_id="patrol", repeat_count=1, workflow_run="run", step_offset=4,
             points=[dict(x=x, y=0, yaw=0) for x in range(4)])
    assert bool(runner.standby.task) == (fault != "map")
    dispatch("standby_tick", seq=2, index=1)
    if fault == "cancel":
        dispatch("standby_end")
    motor._owner = "manual" if fault == "manual" else "nav2"
    motor._brake_on_timeout()
    if fault == "stop":
        motor.brake_local()
    if fault == "off_route":
        nav.pose[1] = .8
    if fault == "no_localization":
        nav.reason = "not_localized"
    if fault == "reconnected":
        motor._receive_motion(dict(source="nav2", command="forward", ts=time.time()), False)
    telemetry()
    runner.standby.seen -= 7 if fault == "stale" else 2
    runner.tick()
    requests = [e.args[1] for e in link.publish_event.call_args_list if e.args[0] == "cmd/nav_motion"]
    if fault not in ("none", "late_stop"):
        assert not requests and not nav.legs
        runner.close()
        return
    assert len(requests) == 1 and not nav.legs
    if fault == "late_stop":
        motor.brake_local()
        assert not motor._receive_motion(requests[0], False, nav=True)[0]
        runner.close()
        return
    assert motor._receive_motion(requests[0], False, nav=True)[0]
    assert not motor._receive_motion(dict(source="nav2", command="forward", ts=time.time()), False)[0]
    telemetry()
    runner.tick()
    assert nav.legs == [(1.45, 2, False)]
    nav.accept_goal()
    runner.tick()
    nav.result.set_result("SUCCEEDED")
    runner.tick()
    assert nav.legs[-1] == (2, 3, True)
    nav.accept_goal()
    runner.tick()
    nav.result.set_result("SUCCEEDED")
    runner.tick()
    runner.close()
    recovered = PiMission(tmp_path / "state.db", link, nav, "office", "v1")
    recovered.tick()
    status = link.publish_event.call_args.args[1]
    assert status["state"] == "SUCCEEDED" and status["progress"]["point_index"] == 3
    assert status["progress"]["workflow_run"] == "run"
    recovered.close()


def test_wsl_mirror_waits_for_matching_ack_and_expires(monkeypatch):
    import json
    from pathlib import Path
    monkeypatch.syspath_prepend(str(Path(__file__).parent / "ros2_configs"))
    import workflow_route_mirror as module
    cfg = Mock(enabled=True, username="test", password="test", robot_id="sim")
    monkeypatch.setattr(module.Ros2MqttMotionClient, "from_env", Mock(return_value=cfg))
    client = Mock()
    monkeypatch.setattr(module, "_create_paho_client", lambda _: client)
    mirror = module.RouteMirror()
    mirror.connected(client, None, None, 0)
    messages = []

    def publish(topic, data, **kwargs):
        msg = json.loads(data)
        messages.append(msg)
        ack = dict(cmd_id=msg["cmd_id"], ts=time.time(), ok=True, detail="standby_ready")
        mirror.message(client, None, SimpleNamespace(retain=False, payload=json.dumps(ack)))
        return SimpleNamespace(rc=0)

    client.publish.side_effect = publish
    node = Mock(control=Path("run.control.json"), index=0, plan=dict(map_id="office", standby_version="v1"))
    mirror.begin(node, [dict(source_route_id="route", target_x=i, target_y=0) for i in range(3)])
    assert len(messages[0]["payload"]["points"]) == 3
    mirror.sent -= 1
    mirror.index = 1
    mirror.tick()
    assert messages[1]["payload"]["index"] == 1
    mirror.last_ack -= 2
    with pytest.raises(RuntimeError):
        mirror.tick()
    mirror.close()
    assert messages[-1]["action"] == "standby_end"
