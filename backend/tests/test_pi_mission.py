"""Pi commands must respect saved zones, workflow ownership and controller handoffs."""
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
