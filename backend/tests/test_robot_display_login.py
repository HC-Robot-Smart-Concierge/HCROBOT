from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import auth
from app.schemas.auth import LoginRequest


@pytest.fixture
def robot(monkeypatch):
    staff = SimpleNamespace(
        id="test-id", username="robot_test", password_hash="test-hash", role="Robot",
        code="RC-TEST", full_name="Test robot", department="Test", is_active=True,
        status="available", location="", avatar_url=None, email=None, phone=None,
        active_session_id="old",
    )
    repo = SimpleNamespace(get_by_username=AsyncMock(return_value=staff), commit=AsyncMock())
    hub = auth.RobotSessionHub()
    socket = AsyncMock()
    hub.register(staff.id, "old", socket)
    monkeypatch.setattr(auth, "robot_session_hub", hub)
    monkeypatch.setattr(auth, "verify_password", lambda password, hashed: password == "test")
    monkeypatch.setattr(auth, "audit", Mock())
    monkeypatch.setattr(auth, "log_event", Mock())
    monkeypatch.setattr(auth, "create_access_token", Mock(return_value="test-token"))
    return staff, repo, socket


@pytest.mark.asyncio
@pytest.mark.parametrize("password,active,status", [("wrong", True, 401), ("test", False, 403), ("test", True, 409)])
async def test_unconfirmed_sign_in_keeps_the_connected_robot(robot, password, active, status):
    staff, repo, socket = robot
    staff.is_active = active
    with pytest.raises(HTTPException) as exc:
        await auth.login(LoginRequest(username=staff.username, password=password), repo)
    assert exc.value.status_code == status
    if status == 409:
        assert exc.value.headers["X-Auth-Error"] == "ROBOT_SESSION_ACTIVE"
    assert staff.active_session_id == "old"
    assert auth.robot_session_hub.connected(staff.id, "old")
    repo.commit.assert_not_awaited()
    socket.send_json.assert_not_awaited()
    socket.close.assert_not_awaited()
    auth.audit.assert_not_called()
    auth.create_access_token.assert_not_called()


@pytest.mark.asyncio
async def test_confirmed_switch_rejects_only_the_old_robot_session(robot):
    staff, repo, socket = robot
    request = LoginRequest(username=staff.username, password="test", replace_robot_session=True)
    result = await auth.login(request, repo)
    assert result.target_dashboard == "robot_display"
    repo.commit.assert_awaited_once()
    payload = auth.create_access_token.call_args.kwargs["data"]
    assert payload["sid"] == staff.active_session_id != "old"
    auth._validate_robot_session(staff, payload)
    with pytest.raises(HTTPException) as exc:
        auth._validate_robot_session(staff, {"sid": "old"})
    assert exc.value.headers["X-Auth-Error"] == "SESSION_REPLACED"
    assert socket.send_json.await_args.args[0]["type"] == "session_replaced"
    socket.close.assert_awaited_once_with(code=4401, reason="SESSION_REPLACED")
    assert not auth.robot_session_hub.connected(staff.id, "old")
    state = auth.audit.call_args.kwargs["after_state"]
    assert state["switch_confirmed"] and state["replaced_connections"] == 1


@pytest.mark.asyncio
async def test_disconnected_robot_can_sign_in_normally(robot):
    staff, repo, socket = robot
    auth.robot_session_hub.unregister(staff.id, "old", socket)
    await auth.login(LoginRequest(username=staff.username, password="test"), repo)
    assert staff.active_session_id != "old"
    socket.close.assert_not_awaited()
    state = auth.audit.call_args.kwargs["after_state"]
    assert not state["switch_confirmed"] and state["replaced_connections"] == 0


@pytest.mark.asyncio
async def test_staff_login_has_no_robot_switch_prompt(robot):
    staff, repo, socket = robot
    staff.role, staff.username = "Admin", "admin"
    result = await auth.login(LoginRequest(username=staff.username, password="test"), repo)
    assert result.target_dashboard == "admin_portal"
    assert "sid" not in auth.create_access_token.call_args.kwargs["data"]
    repo.commit.assert_not_awaited()
    socket.close.assert_not_awaited()
