from dataclasses import dataclass, field
from time import monotonic
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from app.api.v1.endpoints.auth import get_current_user

router = APIRouter(prefix="/simulation-screen")
SESSION_TTL = 25
MAX_SESSIONS = 32
VIEWER_TTL = 8
MAX_VIEWERS = 16


class ScreenStep(BaseModel):
    step_id: str = Field(max_length=200)
    type: Literal["MOVE", "SHOW", "RECOMMEND", "GREET", "SPEAK", "LISTEN", "COMMUNICATE", "CHOICE", "CREATE_REQUEST", "FEEDBACK"]
    params: dict = Field(default_factory=dict)


class ScreenFrame(BaseModel):
    revision: int = Field(ge=0)
    cue: str = Field(default="", max_length=400)
    step: ScreenStep | None = None
    paused: bool = False


@dataclass
class ScreenSession:
    owner_id: str
    expires: float
    frame: ScreenFrame
    viewers: dict[UUID, float] = field(default_factory=dict)


_sessions: dict[UUID, ScreenSession] = {}


@router.put("/{session_id}", status_code=204)
async def publish_screen(session_id: UUID, frame: ScreenFrame, user=Depends(get_current_user)):
    if user.default_dashboard != "admin_portal":
        raise HTTPException(status_code=403, detail="Only administrators can share the Simulator screen")
    if len(frame.model_dump_json().encode("utf-8")) > 16000:
        raise HTTPException(status_code=413, detail="Screen frame is too large")
    now = monotonic()
    for key, session in list(_sessions.items()):
        if session.expires <= now:
            del _sessions[key]
    current = _sessions.get(session_id)
    if current and current.owner_id != user.id:
        raise HTTPException(status_code=403, detail="This Simulator session belongs to another user")
    if not current and len(_sessions) >= MAX_SESSIONS:
        raise HTTPException(status_code=429, detail="Too many shared Simulator screens")
    if not current:
        current = _sessions[session_id] = ScreenSession(user.id, now + SESSION_TTL, frame)
    elif frame.revision >= current.frame.revision:
        current.frame = frame
        current.expires = now + SESSION_TTL
    current.viewers = {key: seen for key, seen in current.viewers.items() if now - seen <= VIEWER_TTL}
    return Response(status_code=204, headers={"X-Simulation-Viewers": str(len(current.viewers))})


@router.get("/{session_id}")
async def read_screen(session_id: UUID, response: Response, viewer: UUID | None = None):
    response.headers["Cache-Control"] = "no-store"
    current = _sessions.get(session_id)
    now = monotonic()
    if not current or current.expires <= now:
        return None
    if viewer:
        current.viewers = {key: seen for key, seen in current.viewers.items() if now - seen <= VIEWER_TTL}
        if viewer in current.viewers or len(current.viewers) < MAX_VIEWERS:
            current.viewers[viewer] = now
    return current.frame
