"""Exercise the real kiosk/worker hand-off with simulated map, localization and motors."""
import json
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import map_escort as api
from app.services.ai import escort_dialogue as dialogue
from app.services.workflow_runtime import WorkflowRuntime


@pytest.mark.asyncio
@pytest.mark.parametrize("stage,reply,expected", [
    ("request", "Tôi đi theo bạn nhé", "unclear"),
    ("choice", "được", "unclear"),
    ("arrival", "Ừ", "unclear"),
    ("confirm", "Em cứ đi trước anh theo sau", "confirm"),
    ("confirm", "Không đi nữa", "unclear"),
    ("confirm", "Để mai đi", "unclear"),
    ("confirm", "Đừng đi", "unclear"),
    ("confirm", "Có xa không?", "unclear"),
    ("confirm", "Ok nhưng đợi một lát", "unclear"),
])
async def test_context_is_required_even_if_model_predicts_consent(monkeypatch, stage, reply, expected):
    mock = AsyncMock(return_value=json.dumps({"intent": "confirm", "certain": True}))
    monkeypatch.setattr(dialogue, "_classify", mock)
    turn = dialogue.GuidanceTurn(text=reply, stage=stage, destination="Sảnh")
    assert (await dialogue.interpret_guidance(turn))["intent"] == expected


def test_new_destination_is_never_consent_and_model_cannot_invent_a_place():
    turn = dialogue.GuidanceTurn(text="Ừ nhưng ghé thang máy trước", stage="confirm", destination="Sảnh")
    result = {"intent": "confirm", "destination": "thang máy", "certain": True}
    assert dialogue.validated_intent(turn, result) == {"intent": "escort", "destination": "thang máy"}
    assert dialogue.validated_intent(turn, {**result, "destination": "Spa"})["intent"] == "unclear"
    assert dialogue.validated_intent(turn, {**result, "certain": False})["intent"] == "unclear"


@pytest.fixture
def patrol(monkeypatch):
    runtime = WorkflowRuntime(sessions=Mock())
    runtime.localized_map = AsyncMock(return_value="lobby")
    runtime.refresh_control = Mock()
    params = {"escort_route_step_id": "route", "escort_arrival_wait_sec": 12}
    item = runtime.running["patrol"] = {
        "process": SimpleNamespace(poll=lambda: None), "guest": {"done": False}, "phase": "GUEST_HOLD",
        "lanes": {"guest": [{"type": "COMMUNICATE", "step_id": "talk", "params": params}]},
        "map_id": "lobby", "escort_hold_id": "visit", "escort_route_step_id": "route",
    }
    monkeypatch.setattr(api, "workflow_runtime", runtime)
    monkeypatch.setattr(api, "validate_route_wall_clearance", Mock())
    points = [SimpleNamespace(id=name, name=name, map_id="lobby", type="waypoint", floor="ground",
                              x=float(x), y=1.0, yaw=0.0) for x, name in enumerate(["Sảnh", "Thang máy A"])]
    repo = SimpleNamespace(list_waypoints=AsyncMock(return_value=points),
                           get_waypoint_by_id=AsyncMock(side_effect=lambda key: next(p for p in points if p.id == key)))
    return runtime, item, repo, SimpleNamespace(id="test-screen")


@pytest.mark.asyncio
async def test_second_leg_requires_fresh_confirmation_and_current_visit(patrol):
    runtime, item, repo, user = patrol
    lookup = dict(patrol_run_id="patrol", communicate_step_id="talk")
    first = await api.resolve_escort(api.EscortLookup(destination="Sảnh", **lookup), user, repo)
    token = api.EscortConfirmation(confirmation=first["confirmation"])
    run = await api.start_escort(token, user, repo)
    trip = item["guest_escort"]
    next_lookup = api.EscortLookup(destination="Thang máy A", previous_confirmation=token.confirmation, **lookup)
    assert (await api.resolve_escort(next_lookup, user, repo))["status"] == "PATROL_UNAVAILABLE"
    runtime.apply_escort_event(item, dict(type="GUEST_ESCORT_ARRIVED", escort_id=run["id"], accepts_followup=True))
    await api.escort_arrival_spoken(token, user)
    assert 11 < trip["command"]["wait_until"] - time.time() <= 12
    assert runtime.guest_escort_turn(run["id"], processing=True)
    assert runtime.guest_escort_turn(run["id"], processing=False)
    assert 11 < trip["command"]["wait_until"] - time.time() <= 12
    second = await api.resolve_escort(next_lookup, user, repo)
    assert second["status"] == "CONFIRM" and item["guest_escort"] is trip
    assert runtime.escort_hold_id("patrol", "lobby", "talk") is None
    next_token = api.EscortConfirmation(confirmation=second["confirmation"])
    next_run = await api.start_escort(next_token, user, repo)
    assert next_run["id"] != run["id"] and run["status"] == "COMPLETED"
    assert item["guest_escort"]["command"]["previous_id"] == run["id"]
    assert item["guest_escort"]["command"]["target"]["target_x"] == 1
    assert not runtime.guest_escort_turn(run["id"], True)
    assert (await api.start_escort(token, user, repo))["status"] == "COMPLETED"
    assert item["guest_escort"]["view"] == next_run


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["expired", "cancelled", "new_hold", "lost_localization", "moved_waypoint"])
async def test_stale_leg_cannot_depart(patrol, change):
    runtime, item, repo, user = patrol
    data = dict(patrol_run_id="patrol", communicate_step_id="talk")
    first = await api.resolve_escort(api.EscortLookup(destination="Sảnh", **data), user, repo)
    token = api.EscortConfirmation(confirmation=first["confirmation"])
    run = await api.start_escort(token, user, repo)
    runtime.apply_escort_event(item, dict(type="GUEST_ESCORT_ARRIVED", escort_id=run["id"], accepts_followup=True))
    await api.escort_arrival_spoken(token, user)
    second = await api.resolve_escort(api.EscortLookup(destination="Thang máy A", previous_confirmation=token.confirmation, **data), user, repo)
    if change == "expired":
        item["guest_escort"]["command"]["wait_until"] = time.time() - 1
        assert not runtime.guest_escort_turn(run["id"], True)
    elif change == "cancelled":
        await api.cancel_escort(token, user)
    elif change == "new_hold":
        item["escort_hold_id"] = "other"
    elif change == "lost_localization":
        runtime.localized_map.return_value = None
    else:
        repo.list_waypoints.return_value[1].x += 1
    with pytest.raises(HTTPException) as error:
        await api.start_escort(api.EscortConfirmation(confirmation=second["confirmation"]), user, repo)
    assert error.value.status_code == 409
    assert item["guest_escort"]["view"] == run


@pytest.mark.asyncio
async def test_default_arrival_wait_is_ten_seconds_and_cancel_finishes_wait_immediately(patrol):
    runtime, item, repo, user = patrol
    item["lanes"]["guest"][0]["params"].pop("escort_arrival_wait_sec", None)
    lookup = dict(patrol_run_id="patrol", communicate_step_id="talk")
    first = await api.resolve_escort(api.EscortLookup(destination="Sảnh", **lookup), user, repo)
    token = api.EscortConfirmation(confirmation=first["confirmation"])
    run = await api.start_escort(token, user, repo)
    trip = item["guest_escort"]
    assert trip["command"]["arrival_wait_sec"] == 10
    runtime.apply_escort_event(item, dict(type="GUEST_ESCORT_ARRIVED", escort_id=run["id"], accepts_followup=True))
    await api.escort_arrival_spoken(token, user)
    assert 9 < trip["command"]["wait_until"] - time.time() <= 10
    await api.cancel_escort(token, user)
    assert trip["command"].get("finish_wait") is True
