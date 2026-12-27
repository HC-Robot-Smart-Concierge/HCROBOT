"""Admin-only controls for the single configured Pi navigation profile."""
import asyncio
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, StrictBool

from app.api.v1.endpoints.auth import require_admin
from app.services.hardware.pi_sync import SyncError, pi_sync
from app.repositories import RobotRepository, get_robot_repository
from .shared import TAG_OPS

router = APIRouter(prefix="/robot/pi-sync", tags=TAG_OPS, dependencies=[Depends(require_admin)])


class Preference(BaseModel):
    auto: StrictBool


class ControllerCommand(BaseModel):
    controller: Literal["pi", "wsl"]
    epoch: str = Field(pattern="^[a-f0-9]{32}$")


class ProfileBinding(BaseModel):
    profile: str = Field(min_length=1, max_length=128)
    epoch: str = Field(pattern="^[a-f0-9]{32}$")


class MapCommand(BaseModel):
    name: str = Field(pattern=r"^[\w-]{1,128}$")
    version: str | None = Field(default=None, pattern="^[a-f0-9]{64}$")
    action: Literal["send", "activate"]


class WifiCommand(BaseModel):
    seconds: Literal[0, 30, 60, 120]
    supervised: StrictBool = False


@router.get("")
async def read_status():
    return await asyncio.to_thread(pi_sync.status)


@router.put("/auto")
async def configure(body: Preference):
    pi_sync.preference(body.auto)
    return {"auto": pi_sync.auto}


@router.post("/profile")
async def bind_profile(body: ProfileBinding, repo: RobotRepository = Depends(get_robot_repository)):
    robot = await repo.get_by_id_or_code(body.profile)
    if not robot or robot.id != body.profile:
        raise HTTPException(404, "Không tìm thấy hồ sơ robot.")
    async with pi_sync.lock:
        status = await asyncio.to_thread(pi_sync.status)
        if not status["can_pair"] or status["epoch"] != body.epoch:
            raise HTTPException(409, "Kiểm tra kết nối Pi và hồ sơ đã liên kết.")
        pi_sync.preference(pi_sync.auto, pair=robot.id)
    return {"profile": robot.id}


@router.post("/controller")
async def set_controller(body: ControllerCommand):
    try:
        await pi_sync.set_controller(body.controller, body.epoch)
    except SyncError as exc:
        raise HTTPException(409, str(exc)) from exc
    return {"controller": body.controller}


@router.post("/map")
async def send_map(body: MapCommand):
    try:
        await pi_sync.send(body.name, activate=body.action == "activate", expected=body.version)
    except SyncError as exc:
        raise HTTPException(409, str(exc)) from exc
    return {"accepted": True}


@router.post("/wifi")
async def change_wifi(body: WifiCommand):
    try:
        await pi_sync.wifi(body.seconds, body.supervised)
    except SyncError as exc:
        raise HTTPException(409, str(exc)) from exc
    return {"accepted": True, "seconds": body.seconds}
