"""Turn a confirmed kiosk request for a named waypoint into one physical run."""

import asyncio
import logging
import math
import re
import time
import unicodedata
import uuid
from datetime import timedelta
from types import SimpleNamespace

import yaml
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.api.v1.endpoints.auth import get_current_user
from app.core.security import create_access_token, decode_access_token
from app.repositories import MapRepository, get_map_repository
from app.schemas.auth import UserAuthProfile
from app.services.ai.escort_dialogue import GuidanceTurn, interpret_guidance
from app.services.hardware.ros2_runtime_service import Ros2RuntimeError, ros2_runtime_service
from app.services.physical_route_geometry import validate_route_wall_clearance
from app.services.workflow_runtime import workflow_runtime
from app.services.hardware import pi_escort
from app.services.hardware.pi_sync import pi_sync

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/escort")
DESTINATION_TYPES = {"waypoint", "endpoint", "service", "room", "elevator"}
GROUND_FLOOR_LABELS = {"ground", "ground floor", "ground level", "tang tret", "tret", "sanh tang 1", "tang 1", "lau 1", "floor 1"}
RESTROOM_NAMES = {"nha ve sinh", "phong ve sinh", "nha ve sinh sanh", "nha ve sinh sanh chinh", "ve sinh",
                  "wc", "toilet", "to let", "toa let", "restroom", "rest room", "washroom", "lobby restroom"}
RESTROOM_PREFIXES = ("nha ve sinh ", "phong ve sinh ", "wc ", "toilet ", "restroom ", "washroom ")
FLOOR_SUFFIX = re.compile(r" (tang tret|tret|ground floor|ground level|(?:tang|lau|floor) \d+)$")
ELEVATOR_NAME = re.compile(r"thang may(?: [a-z0-9]+)?")


class EscortLookup(BaseModel):
    destination: str | None = Field(None, min_length=1, max_length=160)
    floor: int | None = Field(None, ge=-10, le=100)
    patrol_run_id: str | None = Field(None, min_length=1, max_length=80)
    communicate_step_id: str | None = Field(None, min_length=1, max_length=120)
    previous_confirmation: str | None = Field(None, min_length=1, max_length=2500)


class EscortConfirmation(BaseModel):
    confirmation: str = Field(min_length=1, max_length=2500)


class EscortTurn(EscortConfirmation):
    processing: bool


def normalized(value: str) -> str:
    value = unicodedata.normalize("NFKD", value.casefold()).replace("đ", "d")
    value = "".join(c for c in value if not unicodedata.combining(c))
    return " ".join(re.findall(r"[^\W_]+", value))


def destination_name(value: str) -> str:
    return re.sub(r"^(?:cua|loi vao|entrance to|door to) ", "", normalized(value))


def matches_floor(label: str, requested: int | None) -> bool:
    if requested is None:
        return True
    label = normalized(label or "")
    if label in GROUND_FLOOR_LABELS:
        return requested in {0, 1}
    match = re.search(r"\b(?:tang|lau|floor) (\d+)\b", label)
    return bool(match and int(match[1]) == requested)


def waypoint_base_name(name):
    return FLOOR_SUFFIX.sub("", destination_name(name))


def waypoint_floor(point):
    suffix = FLOOR_SUFFIX.search(destination_name(point.name))
    return suffix[1] if suffix else point.floor


def is_restroom_waypoint(name):
    base = waypoint_base_name(name)
    return base in RESTROOM_NAMES or base.startswith(RESTROOM_PREFIXES)


def matching_waypoints(points, destination, floor):
    requested = destination_name(destination)
    if not requested:
        return []
    candidates = [point for point in points if matches_floor(waypoint_floor(point), floor)]
    exact = [point for point in candidates if destination_name(point.name) == requested]
    if exact:
        return exact
    base_name = waypoint_base_name(destination)
    if floor is not None:
        primary_name = waypoint_base_name(destination.split("(", 1)[0])
        same_name = [point for point in candidates
                     if primary_name and waypoint_base_name(point.name.split("(", 1)[0]) == primary_name]
        if same_name:
            return same_name
    if base_name in RESTROOM_NAMES:
        return [point for point in candidates if is_restroom_waypoint(point.name)]
    if base_name == "thang may air":
        return [point for point in candidates if waypoint_base_name(point.name) == "thang may a"]
    if base_name in {"thang may", "hanh may"}:
        return [point for point in candidates if ELEVATOR_NAME.fullmatch(waypoint_base_name(point.name))]
    return []


def point_snapshot(point):
    return [point.name, point.floor, point.x, point.y, point.yaw or 0.0]


def guidance_point(point, map_id):
    return point is not None and point.map_id == map_id and (point.type or "").lower() in DESTINATION_TYPES


async def kiosk_user(user: UserAuthProfile = Depends(get_current_user)):
    if user.default_dashboard != "robot_display":
        raise HTTPException(403, "Chỉ tài khoản màn hình robot được yêu cầu dẫn đường.")
    return user


def escort_claim(payload, user):
    claim = decode_access_token(payload.confirmation)
    if not claim or claim.get("kind") != "robot_escort" or claim.get("kiosk") != user.id:
        raise HTTPException(409, "Xác nhận dẫn đường đã hết hạn hoặc không hợp lệ.")
    return claim


def escort_start_conflict(detail: str, *, reason: str | None = None) -> HTTPException:
    logger.warning("Escort start rejected: %s", reason or detail)
    return HTTPException(status_code=409, detail=detail)


@router.post("/interpret")
async def interpret_escort(payload: GuidanceTurn, user=Depends(kiosk_user)):
    return await interpret_guidance(payload)


@router.post("/resolve")
async def resolve_escort(payload: EscortLookup, user=Depends(kiosk_user),
                         repo: MapRepository = Depends(get_map_repository)):
    pi = None
    state = pi_sync.bridge.get_mission_status() if pi_sync.profile and not payload.patrol_run_id else {}
    sync = state.get("map_sync") or {}
    if sync.get("controller") == "pi":
        if not pi_escort.available(pi_sync.profile, state) or not state.get("map_id"):
            return {"status": "UNAVAILABLE"}
        map_id = state["map_id"]
        pi = dict(profile=pi_sync.profile, epoch=sync["epoch"], version=state.get("map_version"))
    else:
        map_id = await workflow_runtime.localized_map()
        if not map_id or not await workflow_runtime.can_execute(map_id):
            return {"status": "UNAVAILABLE"}
    floor = payload.floor
    hold_id = None
    previous_id = None
    if payload.previous_confirmation:
        previous = escort_claim(EscortConfirmation(confirmation=payload.previous_confirmation), user)
        if (not payload.patrol_run_id or previous.get("patrol_run_id") != payload.patrol_run_id
                or previous.get("communicate_step_id") != payload.communicate_step_id
                or previous.get("map_id") != map_id):
            return {"status": "PATROL_UNAVAILABLE"}
        previous_id = previous["run_id"]
    if payload.patrol_run_id and payload.destination is not None:
        hold_id = workflow_runtime.escort_hold_id(payload.patrol_run_id, map_id, payload.communicate_step_id, previous_id)
        if not hold_id:
            return {"status": "PATROL_UNAVAILABLE"}
    points = [p for p in await repo.list_waypoints(map_id) if guidance_point(p, map_id)]
    if payload.destination is None:
        names = sorted({p.name for p in points if matches_floor(waypoint_floor(p), floor)})
        return {"status": "DIRECTORY", "names": names[:10], "total": len(names)}
    matches = matching_waypoints(points, payload.destination, floor)
    if len(matches) > 1:
        return {"status": "AMBIGUOUS", "names": sorted({point.name for point in matches})[:10]}
    if not matches:
        return {"status": "NO_MATCH"}
    point = matches[0]
    snapshot = point_snapshot(point)
    if not all(math.isfinite(value) for value in snapshot[2:]):
        return {"status": "UNAVAILABLE"}
    if payload.patrol_run_id:
        if workflow_runtime.escort_hold_id(payload.patrol_run_id, map_id, payload.communicate_step_id, previous_id) != hold_id:
            return {"status": "PATROL_UNAVAILABLE"}
    confirmation = create_access_token({
        "kind": "robot_escort", "kiosk": user.id, "map_id": map_id, "waypoint": point.id,
        "snapshot": snapshot, "run_id": f"GUIDE-{uuid.uuid4().hex}", "confirm_until": time.time() + 45,
        "patrol_run_id": payload.patrol_run_id, "hold_id": hold_id,
        "previous_id": previous_id, "pi": pi,
        "communicate_step_id": payload.communicate_step_id,
    }, expires_delta=timedelta(minutes=15))
    return {"status": "CONFIRM", "name": point.name, "confirmation": confirmation}


@router.post("/start")
async def start_escort(payload: EscortConfirmation, user=Depends(kiosk_user),
                       repo: MapRepository = Depends(get_map_repository)):
    try:
        claim = escort_claim(payload, user)
    except HTTPException as exc:
        raise escort_start_conflict(exc.detail) from exc
    run_id = claim["run_id"]
    patrol_run_id = claim.get("patrol_run_id")
    run = workflow_runtime.guest_escort_status(run_id) if patrol_run_id else await workflow_runtime.get_run(run_id)
    if run:
        return run
    if time.time() > claim["confirm_until"]:
        raise escort_start_conflict("Đã quá thời gian xác nhận. Quý khách vui lòng yêu cầu lại.")
    map_id = claim["map_id"]
    pi = claim.get("pi")
    current_map = map_id if pi else await workflow_runtime.localized_map()
    if not pi and (current_map != map_id or not await workflow_runtime.can_execute(map_id)):
        raise escort_start_conflict(
            "Robot chưa định vị trên đúng bản đồ.",
            reason=f"Robot chưa sẵn sàng trên bản đồ yêu cầu {map_id!r}. Bản đồ đã định vị: {current_map!r}.",
        )
    point = await repo.get_waypoint_by_id(claim["waypoint"])
    if point is None or not guidance_point(point, map_id) or point_snapshot(point) != claim["snapshot"]:
        raise escort_start_conflict("Điểm đến đã thay đổi. Quý khách vui lòng yêu cầu lại.")
    try:
        name = ros2_runtime_service.normalize_map_name(map_id)
        if name != map_id:
            raise ValueError("Invalid map ID for physical guidance")
        yaml_path = ros2_runtime_service.maps_dir / f"{name}.yaml"
        await asyncio.to_thread(validate_route_wall_clearance, [point], yaml_path)
    except (ValueError, OSError, TypeError, KeyError, yaml.YAMLError, Ros2RuntimeError) as exc:
        raise escort_start_conflict(
            "Điểm đến hiện chưa đi được trên bản đồ.",
            reason=f"Không kiểm tra được điểm đến trên {map_id!r}: {exc}",
        ) from exc
    params = {
        "map_id": map_id, "frame_id": "map", "target_x": point.x, "target_y": point.y,
        "target_yaw": point.yaw or 0.0, "target_type": "WAYPOINT", "next_step_id": "END",
    }
    if patrol_run_id:
        try:
            return workflow_runtime.start_guest_escort(
                patrol_run_id, claim.get("hold_id"), map_id, run_id, params, claim["exp"],
                communicate_step_id=claim.get("communicate_step_id"), previous_id=claim.get("previous_id"))
        except ValueError as exc:
            raise escort_start_conflict(str(exc)) from exc
    if pi:
        from app.api.v1.endpoints.operations.robot_hardware import (
            EndpointMission, _check_mission_zones, _mission_context,
        )
        state = pi_sync.bridge.get_mission_status()
        if (not pi_escort.available(pi_sync.profile, state) or pi["profile"] != pi_sync.profile
                or pi["epoch"] != state["map_sync"]["epoch"] or pi["version"] != state.get("map_version")):
            raise escort_start_conflict("Pi hoặc bản đồ đã thay đổi. Vui lòng yêu cầu lại.")
        task = EndpointMission(robot_id=pi["profile"], mission_id=run_id.removeprefix("GUIDE-"),
                               map_id=map_id, x=point.x, y=point.y, yaw=point.yaw or 0.0)
        context = await asyncio.to_thread(_mission_context, task, state)
        _check_mission_zones([task], await repo.list_zones(map_id))
        try:
            return await pi_escort.start(workflow_runtime, pi_sync.bridge, task, context, point, params)
        except ValueError as exc:
            raise escort_start_conflict(str(exc)) from exc
    workflow = SimpleNamespace(
        id=run_id, name=f"Dẫn đường · {point.name}", is_active=True,
        execution_config={"execution_mode": "ROBOT"},
        steps=[{"step_id": "guide", "type": "MOVE", "title": point.name, "params": params}],
    )
    try:
        return await workflow_runtime.enqueue(workflow, repo, run_id=run_id, local_only=True)
    except ValueError as exc:
        raise escort_start_conflict(str(exc)) from exc


@router.post("/status")
async def escort_status(payload: EscortConfirmation, user=Depends(kiosk_user)):
    claim = escort_claim(payload, user)
    run = (workflow_runtime.guest_escort_status(claim["run_id"]) if claim.get("patrol_run_id")
           else await workflow_runtime.get_run(claim["run_id"]))
    if not run:
        raise HTTPException(404, "Chưa có lượt dẫn đường.")
    if claim.get("pi") and run.get("status") in ("PENDING", "RUNNING", "CANCELLING"):
        state = pi_sync.bridge.get_mission_status()
        run["awaiting_pi"] = not state.get("online") or state.get("mission_id") != claim["run_id"][6:]
    return run


@router.post("/arrival-spoken")
async def escort_arrival_spoken(payload: EscortConfirmation, user=Depends(kiosk_user)):
    claim = escort_claim(payload, user)
    if claim.get("patrol_run_id"):
        workflow_runtime.guest_escort_arrival_spoken(claim["run_id"])
    return {"ok": True}


@router.post("/arrival-turn")
async def escort_arrival_turn(payload: EscortTurn, user=Depends(kiosk_user)):
    claim = escort_claim(payload, user)
    if not claim.get("patrol_run_id") or not workflow_runtime.guest_escort_turn(claim["run_id"], payload.processing):
        raise HTTPException(409, "Robot đã kết thúc thời gian chờ tại điểm đến.")
    return {"ok": True}


@router.post("/cancel")
async def cancel_escort(payload: EscortConfirmation, user=Depends(kiosk_user)):
    claim = escort_claim(payload, user)
    run = (workflow_runtime.guest_escort_status(claim["run_id"], cancel=True) if claim.get("patrol_run_id")
           else await workflow_runtime.cancel(claim["run_id"]))
    if not run:
        raise HTTPException(404, "Chưa có lượt dẫn đường.")
    return run
