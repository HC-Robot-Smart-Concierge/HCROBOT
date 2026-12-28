"""Pi commands must respect saved zones, workflow ownership and controller handoffs."""
import json
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.api.v1.endpoints.operations import robot_hardware as api
from app.repositories import get_map_repository
from app.services.hardware.pi_sync import PiSync, SyncError
from app.services.workflow_runtime import workflow_runtime


@pytest.mark.asyncio
async def test_eco_mode_requires_admin_current_paired_pi_and_matching_ack(monkeypatch):
    app = FastAPI()
    app.include_router(api.router)
    bridge = Mock(robot_id="pi")
    bridge.get_status.return_value = dict(broker_connected=True, robot_online=True, robot_id="pi")
    eco = dict(mode="auto", active=False, robot_id="pi", sampled_at=time.time())
    bridge.get_latest_hardware.return_value = {"eco": eco}
    monkeypatch.setattr(api, "mqtt_bridge", bridge)
    monkeypatch.setattr(api, "pi_sync", SimpleNamespace(profile="lab"))
    url = "/robot/eco-mode"
    task = {"robot_id": "lab", "mode": "eco"}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.post(url, json=task)).status_code == 401
        app.dependency_overrides[api.require_admin_fast] = lambda: {}
        assert (await client.post(url, json={**task, "mode": "turbo"})).status_code == 422
        assert (await client.post(url, json={**task, "robot_id": "RC-001"})).status_code == 409
        for key, value in [("robot_id", "other"), ("sampled_at", time.time()-60), ("mode", "unsupported")]:
            with monkeypatch.context() as change:
                change.setitem(eco, key, value)
                assert (await client.post(url, json=task)).status_code == 409
        with monkeypatch.context() as change:
            change.setitem(bridge.get_status.return_value, "robot_online", False)
            assert (await client.post(url, json=task)).status_code == 409
        bridge.publish_system_command.assert_not_called()
        assert api._eco_state("lab")["profile"] == "lab"
        for ack, code in [(None, 504), ({"ok": False}, 409), ({"ok": True, "detail": "eco_mode:normal"}, 502),
                          ({"ok": True, "detail": "eco_mode:eco"}, 200)]:
            bridge.publish_system_command.return_value = dict(ok=True, acked=bool(ack), ack=ack)
            res = await client.post(url, json=task)
            assert res.status_code == code
        assert res.json() == {**task, "confirmed": True}
        bridge.publish_system_command.assert_called_with("set_eco_mode", {"mode": "eco"}, wait_ack_sec=5)


@pytest.mark.asyncio
async def test_wifi_adapter_requires_paired_live_robot_idle_and_exact_ack(monkeypatch):
    app = FastAPI()
    app.include_router(api.router)
    bridge = Mock(robot_id="pi")
    bridge.get_status.return_value = dict(broker_connected=True, robot_online=True, robot_id="pi")
    adapter = dict(mode="auto", controllable=True, state="active", interface="wlx55", robot_id="pi",
                   sampled_at=time.time(), cards=[dict(kind="usb")])
    bridge.get_latest_hardware.return_value = {"wifi": {"adapter": adapter, "interface": "wlx55"}}
    bridge.get_mission_status.return_value = {"state": "IDLE"}
    monkeypatch.setattr(api, "mqtt_bridge", bridge)
    monkeypatch.setattr(api, "pi_sync", SimpleNamespace(profile="lab"))
    runs = AsyncMock(return_value={})
    monkeypatch.setattr(workflow_runtime, "current_workflows", runs)
    url = "/robot/wifi-adapter"
    task = {"robot_id": "lab", "mode": "usb"}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.post(url, json=task)).status_code == 401
        app.dependency_overrides[api.require_admin_fast] = lambda: {}
        assert (await client.post(url, json={**task, "mode": "wlan0"})).status_code == 422
        assert (await client.post(url, json={**task, "mode": "onboard"})).status_code == 409
        assert (await client.post(url, json={**task, "robot_id": "other"})).status_code == 409
        for key, value in [("sampled_at", time.time() - 20), ("robot_id", "wrong"),
                           ("interface", "wlan0"), ("state", "switching"), ("controllable", False)]:
            with monkeypatch.context() as change:
                change.setitem(adapter, key, value)
                assert (await client.post(url, json=task)).status_code == 409
        bridge.get_mission_status.return_value = {"state": "RUNNING"}
        assert (await client.post(url, json=task)).status_code == 409
        bridge.get_mission_status.return_value = {"state": "IDLE"}
        runs.return_value = {"robot": {"run_id": "busy"}}
        assert (await client.post(url, json=task)).status_code == 409
        runs.return_value = {}
        bridge.publish_system_command.assert_not_called()
        for ack, code in [(None, 504), ({"ok": False}, 409), ({"ok": True, "detail": "wifi_adapter:auto"}, 502),
                          ({"ok": True, "detail": "wifi_adapter:usb"}, 200)]:
            bridge.publish_system_command.return_value = dict(ok=True, acked=bool(ack), ack=ack)
            res = await client.post(url, json=task)
            assert res.status_code == code
        assert res.json() == {**task, "confirmed": True}
        bridge.publish_system_command.assert_called_with("set_wifi_adapter", {"mode": "usb"}, wait_ack_sec=5)


def test_embedded_nmcli_scan_and_switch_worker_compile_and_verify_right_interface():
    import ast
    from app.services.hardware.pi5_wifi_service import _SSH_WIFI_SCAN_SCRIPT, _SSH_WIFI_SWITCH_LAUNCHER
    compile(_SSH_WIFI_SCAN_SCRIPT, "scan", "exec")
    launcher = ast.parse(_SSH_WIFI_SWITCH_LAUNCHER)
    worker = next(node.value.value for node in launcher.body if isinstance(node, ast.Assign)
                  and getattr(node.targets[0], "id", "") == "worker_code")
    compile(worker, "switch", "exec")
    verify = next(n for n in ast.parse(worker).body if isinstance(n, ast.FunctionDef) and n.name == "check_connectivity")
    run = Mock(return_value=SimpleNamespace(returncode=0, stdout="yes:Other"))
    scope = {"run_nmcli": run, "ifargs": ["ifname", "wlx55"]}
    exec(compile(ast.Module(body=[verify], type_ignores=[]), "verify", "exec"), scope)
    assert scope["check_connectivity"]("Lab") == (False, "wifi_not_active")
    assert run.call_args.args[0][-4:] == ["ifname", "wlx55", "--rescan", "no"]


def test_pi_blockage_alert_is_deduplicated_and_survives_wifi_outage():
    from app.services.hardware.mqtt_bridge import BackendMQTTBridge
    bridge = BackendMQTTBridge(enabled=True, robot_id="sim")
    notify = Mock()
    bridge.set_alert_callback(notify)
    clock = time.time() - 1

    def publish(phase, obstacle="one", *, state="RUNNING", age=0, retained=False):
        nonlocal clock
        clock += .01
        data = dict(robot_id="sim", ts=clock-age, mission_id="a"*32, state=state, map_id="hall",
                    pose=[1, 2, 0], progress=dict(lap=2, point_index=1),
                    avoidance=dict(phase=phase, obstacle_id=obstacle, elapsed_sec=16))
        msg = SimpleNamespace(topic="hcrobot/sim/mission/status", payload=json.dumps(data).encode(), retain=retained)
        bridge._on_message(None, None, msg)

    for phase in ("observing", "checking", "detouring", "planning"):
        publish(phase)
    publish("waiting", retained=True)
    publish("waiting", age=15)
    publish("waiting", state="CANCELED")
    notify.assert_not_called()
    # The first live status after reconnect may already be a long wait.
    for phase in ("waiting", "waiting", "planning", "waiting"):
        publish(phase)
    notify.assert_called_once()
    alert = notify.call_args.args[0]
    assert alert["alert_type"] == "stuck" and alert["location"] == "hall"
    assert alert["pose"] == {"x": 1, "y": 2}
    assert bridge.get_mission_status()["avoidance"]["phase"] == "waiting"
    publish("waiting", "two")
    assert notify.call_count == 2


@pytest.mark.asyncio
async def test_route_review_is_read_only_and_resume_rechecks_real_pi_state(monkeypatch):
    app = FastAPI()
    app.include_router(api.router)
    points = [dict(id=str(i), name=f"P{i}", x=i, y=0, yaw=0) for i in range(3)]
    route = dict(map_id="hall", points=points)
    task = dict(robot_id="RC-001", mission_id="b" * 32, route_id="gate", map_id="hall",
                route=route, repeat_count=1)
    repo = Mock()
    repo.get_by_id = AsyncMock(return_value=SimpleNamespace(is_active=True, execution_config={"route": route}))
    app.dependency_overrides[api.get_workflow_repository] = lambda: repo
    monkeypatch.setattr(api.settings, "PI_NAV_PROFILE", "RC-001")
    monkeypatch.setattr(api, "navigation_map", lambda name: ({}, "v1"))
    monkeypatch.setattr(api, "validate_route_wall_clearance", lambda *args: None)
    monkeypatch.setattr(api.MapRepository, "list_zones", AsyncMock(return_value=[]))
    monkeypatch.setattr(workflow_runtime, "current_workflows", AsyncMock(return_value={"robot": None}))
    target = dict(route_id="gate", map_id="hall", map_version="v1", repeat_count=1,
                  points=[dict(x=i, y=0, yaw=0) for i in range(3)])
    status = dict(online=True, session="motor-session", map_id="hall", map_version="v1",
                  mission_id="a" * 32, state="INTERRUPTED", follow_path_ready=True, route_recovery=True,
                  pose=[0, 0, 0], map_sync=dict(controller="pi", stationary=True), target=target,
                  progress=dict(lap=1, point_index=2))
    bridge = Mock(robot_id="hc_pi5_01")
    bridge.get_mission_status.return_value = status
    bridge.get_status.return_value = dict(broker_connected=True, robot_online=True, robot_id=bridge.robot_id)
    bridge.get_latest_sensors.return_value = dict(ts=time.time(), emergency_stopped=False, safety=dict(controller="pi", motion="stop"))
    bridge.get_latest_hardware.return_value = {}
    bridge.publish_system_command.return_value = dict(ok=True, acked=True, ack={"ok": True})
    monkeypatch.setattr(api, "mqtt_bridge", bridge)
    url = "/robot/mission/route"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.post(url + "/preflight", json=task)).status_code == 401
        app.dependency_overrides[api.require_admin_fast] = lambda: {}
        review = (await client.post(url + "/preflight", json=task)).json()
        assert review["ready"] and review["checkpoint"]["index"] == 1
        task["resume_from"] = review["checkpoint"]["run_id"]
        for field, invalid in [("map_version", "v2"), ("blocked", "no_lidar"), ("mission_id", "c" * 32),
                               ("pose", [0, None, 0]),
                               ("route_recovery", False), ("progress", dict(lap=2, point_index=1)),
                               ("map_sync", dict(controller="pi", stationary=False))]:
            with monkeypatch.context() as change:
                change.setitem(status, field, invalid)
                assert (await client.post(url, json=task)).status_code == 409
        with monkeypatch.context() as change:
            change.setitem(bridge.get_status.return_value, "robot_id", "different_pi")
            assert (await client.post(url, json=task)).status_code == 409
        bridge.publish_system_command.assert_not_called()
        assert (await client.post(url, json={**task, "index": 0})).status_code == 200
    bridge.publish_system_command.assert_called_once()
    action, payload = bridge.publish_system_command.call_args.args
    assert action == "resume_route" and payload["session"] == "motor-session"
    assert payload["resume_from"] == "a" * 32 and "index" not in payload


@pytest.mark.asyncio
@pytest.mark.parametrize("block", ["NO_STOP", "KEEP_OUT", "workflow", None])
async def test_endpoint_checks_map_and_robot_before_mqtt(monkeypatch, block):
    app = FastAPI()
    app.include_router(api.router)
    repo = Mock()
    zone = SimpleNamespace(type=block, name="Door", x=1, y=2, width=1, height=1)
    repo.list_zones = AsyncMock(return_value=[zone] if block in ("NO_STOP", "KEEP_OUT") else [])
    app.dependency_overrides[get_map_repository] = lambda: repo
    monkeypatch.setattr(api.settings, "PI_NAV_PROFILE", "RC-001")
    monkeypatch.setattr(api, "navigation_map", lambda name: ({}, "v1"))
    bridge = Mock()
    bridge.get_mission_status.return_value = dict(
        online=True, session="initial", map_id="hall", map_version="v1", map_sync={"controller": "pi"})
    bridge.publish_system_command.return_value = dict(ok=True, acked=True, ack={"ok": True})
    monkeypatch.setattr(api, "mqtt_bridge", bridge)
    current = AsyncMock(return_value={"robot": {"run_id": "busy"} if block == "workflow" else None})
    monkeypatch.setattr(workflow_runtime, "current_workflows", current)
    task = dict(robot_id="RC-001", map_id="hall", mission_id="a" * 32, x=1, y=2, yaw=0)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.post("/robot/mission", json=task)).status_code == 401
        bridge.publish_system_command.assert_not_called()
        app.dependency_overrides[api.require_admin_fast] = lambda: {}
        response = await client.post("/robot/mission", json=task)
    if block:
        assert response.status_code == 409
        bridge.publish_system_command.assert_not_called()
    else:
        assert response.status_code == 200 and response.json()["confirmed"]
        bridge.publish_system_command.assert_called_once()
        action, payload = bridge.publish_system_command.call_args.args
        assert action == "navigate_endpoint" and payload["session"] == "initial"
    repo.list_zones.assert_awaited_once_with("hall")
    if block in ("workflow", None):
        current.assert_awaited_once_with(robot_id="RC-001")


@pytest.mark.asyncio
@pytest.mark.parametrize("controller,switching", [(None, False), ("wsl", False), ("pi", True)])
async def test_wifi_pause_requires_confirmed_pi_control(tmp_path, controller, switching):
    bridge = Mock()
    bridge.get_mission_status.return_value = dict(
        online=True, state="RUNNING", map_sync=dict(controller=controller, switching=switching))
    bridge.get_latest_sensors.return_value = {"wifi_radio": {"nonce": "fresh", "enabled": True}}
    sync = PiSync(SimpleNamespace(runtime_dir=tmp_path, maps_dir=tmp_path), bridge)
    sync.pair = "RC-001"
    sync.command = AsyncMock()
    with pytest.raises(SyncError):
        await sync.wifi(30, True)
    sync.command.assert_not_awaited()
    await sync.wifi(0, False)
    sync.command.assert_awaited_once_with("wifi_radio", {"seconds": 0, "nonce": "fresh"})
