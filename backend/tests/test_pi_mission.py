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


@pytest.mark.asyncio
async def test_route_standby_reconciles_only_matching_failed_run():
    from app.services.hardware.pi_sync import sync_transferred_route
    run = SimpleNamespace(robot_id="lab", active_robot_id=None, status="FAILED", events=[],
                          payload=dict(map_id="office", pi_standby=dict(mission_id="abc", step_index=2, count=4)))
    db = AsyncMock()
    db.get.return_value = run
    runtime = Mock()
    runtime.sessions.return_value.__aenter__ = AsyncMock(return_value=db)
    runtime.sessions.return_value.__aexit__ = AsyncMock(return_value=False)
    state = dict(online=True, progress=dict(workflow_run="run", transferred=True, step_offset=2, point_index=3),
                 state="SUCCEEDED", mission_id="abc", updated=300, map_id="office")
    await sync_transferred_route(runtime, "lab", dict(state, mission_id="other"))
    db.commit.assert_not_awaited()
    for _ in range(2):
        await sync_transferred_route(runtime, "lab", state)
    db.commit.assert_awaited_once()
    assert run.current_step_index == 5 and run.payload["recovery_blocked"]
    assert run.status == "FAILED" and run.events[-1]["state"] == "SUCCEEDED"


@pytest.mark.asyncio
async def test_ssh_session_manager_and_http_disconnect_controls(monkeypatch):
    import asyncio
    from app.api.v1.endpoints.operations import robot_ssh
    from app.services.hardware.pi5_ssh_session_manager import Pi5SshSessionManager

    def make_client():
        channel = SimpleNamespace(
            closed=False,
            exit_status_ready=lambda: False,
            recv_ready=lambda: False,
            settimeout=lambda *_: None,
            close=Mock(),
        )
        return SimpleNamespace(invoke_shell=Mock(return_value=channel), close=Mock())

    manager = Pi5SshSessionManager(client_factory=lambda *_: make_client())
    loop = asyncio.get_running_loop()
    first, reused = manager.get_or_create("RC-001", host="100.93.152.7", port=22, user="phuc")
    assert not reused and manager.get_status("RC-001")["active"]
    _, q1 = first.subscribe(loop)
    second, reused_new = manager.get_or_create("RC-001", host="100.93.152.7", port=22, user="phuc", force_new=True)
    assert not reused_new and second is not first
    evt1 = await asyncio.wait_for(q1.get(), timeout=1)
    assert evt1["closed"] and evt1["manual_disconnect"] is False
    _, q2 = second.subscribe(loop)

    app = FastAPI()
    app.include_router(robot_ssh.router)
    monkeypatch.setattr(robot_ssh, "ssh_session_manager", manager)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.get("/robot/ssh/status", params={"robot_id": "RC-001"})).status_code == 401
        assert (await client.delete("/robot/ssh/session", params={"robot_id": "RC-001"})).status_code == 401
        app.dependency_overrides[robot_ssh.require_admin] = lambda: SimpleNamespace(username="admin")
        status_res = await client.get("/robot/ssh/status", params={"robot_id": "RC-001"})
        assert status_res.status_code == 200 and status_res.json()["active"] is True
        del_res = await client.delete("/robot/ssh/session", params={"robot_id": "RC-001"})
        assert del_res.status_code == 200 and del_res.json() == {"closed": True, "robot_id": "RC-001"}
        evt2 = await asyncio.wait_for(q2.get(), timeout=1)
        assert evt2["closed"] and evt2["manual_disconnect"] is True
        assert (await client.get("/robot/ssh/status", params={"robot_id": "RC-001"})).json()["active"] is False


@pytest.mark.asyncio
async def test_pi_sync_status_and_wifi_endpoint_safety_guards(tmp_path, monkeypatch):
    from app.api.v1.endpoints.operations import pi_sync as pi_sync_api

    sensors = {"emergency_stopped": True, "wifi_radio": {"nonce": "n1", "enabled": True, "tools": {"nmcli": True, "systemd-run": True}}}
    bridge = Mock()
    bridge.get_mission_status.return_value = dict(
        online=True, state="IDLE", map_id="hall", map_version="v1",
        map_sync=dict(controller="pi", stationary=True, sync_session="s1", epoch="a" * 32, switching=False, versions={}),
    )
    bridge.get_latest_sensors.return_value = sensors
    sync = PiSync(SimpleNamespace(runtime_dir=tmp_path, maps_dir=tmp_path), bridge)
    unpaired = sync.status()
    assert unpaired["telemetry_live"] is True and unpaired["emergency_stopped"] is True and not unpaired["profile"]
    sync.pair = "RC-001"
    sync.command = AsyncMock(return_value="wifi_timer_armed")

    app = FastAPI()
    app.include_router(pi_sync_api.router)
    monkeypatch.setattr(pi_sync_api, "pi_sync", sync)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.post("/robot/pi-sync/wifi", json={"seconds": 30, "supervised": True})).status_code == 401
        app.dependency_overrides[pi_sync_api.require_admin] = lambda: {}
        assert (await client.post("/robot/pi-sync/wifi", json={"seconds": 45, "supervised": True})).status_code == 422
        assert (await client.post("/robot/pi-sync/wifi", json={"seconds": 30, "supervised": False})).status_code == 409
        sensors["wifi_radio"]["enabled"] = False
        assert (await client.post("/robot/pi-sync/wifi", json={"seconds": 30, "supervised": True})).status_code == 409
        sensors["wifi_radio"]["enabled"] = True
        ok_pause = await client.post("/robot/pi-sync/wifi", json={"seconds": 30, "supervised": True})
        assert ok_pause.status_code == 200 and ok_pause.json() == {"accepted": True, "seconds": 30}
        bridge.get_mission_status.return_value["map_sync"]["controller"] = "wsl"
        assert (await client.post("/robot/pi-sync/wifi", json={"seconds": 30, "supervised": True})).status_code == 409
        restore = await client.post("/robot/pi-sync/wifi", json={"seconds": 0, "supervised": False})
        assert restore.status_code == 200 and restore.json() == {"accepted": True, "seconds": 0}
    bridge.get_latest_sensors.return_value = None
    assert sync.status()["telemetry_live"] is False and sync.status()["emergency_stopped"] is None
