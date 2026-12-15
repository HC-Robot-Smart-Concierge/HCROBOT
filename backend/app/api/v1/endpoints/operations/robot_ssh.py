"""Admin API for Pi 5 hardware MAC verification, live online probe, and persistent Web SSH."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import json
import logging
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect, status
from pydantic import BaseModel, Field

from app.api.v1.endpoints.auth import require_admin, resolve_dashboard_for_staff
from app.core.config import settings
from app.core.database import AsyncSessionLocal
from app.core.security import decode_access_token
from app.interceptors import RouteInterceptor
from app.repositories import RobotRepository, StaffRepository, get_robot_repository
from app.repositories.robot_repository import DEFAULT_ROBOT_ID
from app.services.hardware.pi5_ssh_service import (
    normalize_mac,
    probe_pi5_connection,
)
from app.services.hardware.pi5_ssh_session_manager import ssh_session_manager
from .shared import TAG_OPS

logger = logging.getLogger("hcrobot.pi5_ssh")

router = APIRouter(route_class=RouteInterceptor)


class RobotVerifyConnectionRequest(BaseModel):
    robot_id: str = Field(default=DEFAULT_ROBOT_ID, max_length=50)
    ip_address: Optional[str] = Field(default=None, max_length=50)
    mac_address: Optional[str] = Field(default=None, max_length=32)
    sync_to_profile: bool = True


async def _authenticate_admin_ws(token: Optional[str]) -> tuple[Optional[str], Optional[str]]:
    """Verify JWT token from WebSocket query using the same rules as require_admin."""
    if not token:
        return None, "Thieu token dang nhap Admin."
    payload = decode_access_token(token)
    if not payload or not payload.get("sub"):
        return None, "Token dang nhap Admin khong hop le hoac da het han."
    async with AsyncSessionLocal() as session:
        repo = StaffRepository(session)
        staff = await repo.get_by_id(str(payload["sub"]))
        if not staff:
            return None, "Khong tim thay tai khoan Admin."
        if staff.is_active is False or (staff.status or "").lower() in {"inactive", "deleted"}:
            return None, "Tai khoan Admin dang bi khoa."
        if resolve_dashboard_for_staff(staff) != "admin_portal":
            return None, "Chi tai khoan Admin moi duoc mo Web SSH."
        return staff.username, None


async def _resolve_robot_target(
    robot_id: str,
    host_override: Optional[str],
    user_override: Optional[str] = None,
) -> tuple[str, int, str]:
    user = (user_override or settings.PI5_SSH_USER or "phuc").strip()
    if host_override and host_override.strip():
        return host_override.strip(), settings.PI5_SSH_PORT, user
    async with AsyncSessionLocal() as session:
        repo = RobotRepository(session)
        robot = await repo.get_by_id_or_code(robot_id)
        host = ((robot.ip_address if robot else None) or "").strip()
        if not host and robot_id in (DEFAULT_ROBOT_ID, "hc_pi5_01"):
            host = settings.PI5_SSH_HOST.strip()
        if not host:
            raise ValueError("Chua cau hinh dia chi Pi cho robot nay.")
        return host, settings.PI5_SSH_PORT, user


@router.post(
    "/robot/verify-connection",
    tags=TAG_OPS,
    summary="Kiem tra ket noi thuc te, do ping va xac thuc dia chi MAC cua Raspberry Pi 5",
    dependencies=[Depends(require_admin)],
)
async def verify_robot_connection(
    payload: RobotVerifyConnectionRequest,
    repo: RobotRepository = Depends(get_robot_repository),
) -> Dict[str, Any]:
    robot = await repo.get_by_id_or_code(payload.robot_id)
    if not robot and payload.robot_id in (DEFAULT_ROBOT_ID, "hc_pi5_01"):
        robot = await repo.ensure_default_robot()
    if not robot:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Khong tim thay robot '{payload.robot_id}'")

    try:
        expected_mac = normalize_mac(payload.mac_address) if payload.mac_address else normalize_mac(robot.mac_address)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc

    target_host = (payload.ip_address or robot.ip_address or "").strip()
    if not target_host and robot.id == DEFAULT_ROBOT_ID:
        target_host = settings.PI5_SSH_HOST.strip()
    if not target_host:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Chưa cấu hình địa chỉ Pi cho robot này.")
    probe = await asyncio.to_thread(
        probe_pi5_connection,
        target_host,
        expected_mac=expected_mac,
        timeout=5.0,
    )

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    robot.is_online = bool(probe["online"])
    if probe["online"]:
        robot.last_heartbeat = now
        if payload.sync_to_profile:
            if payload.ip_address:
                robot.ip_address = target_host
            if probe.get("detected_mac") and not robot.mac_address:
                robot.mac_address = probe["detected_mac"]
            if probe.get("serial_number") and (not robot.serial_number or robot.serial_number.startswith("SN-HCR-")):
                robot.serial_number = probe["serial_number"]
    robot.updated_at = now
    await repo.commit()
    await repo.refresh(robot)

    return {
        **probe,
        "robot_id": robot.id,
        "saved_mac_address": robot.mac_address,
        "saved_ip_address": robot.ip_address,
        "saved_serial_number": robot.serial_number,
        "is_online": robot.is_online,
    }


@router.get(
    "/robot/ssh/status",
    tags=TAG_OPS,
    summary="Trang thai phien SSH chay nen hien tai cua Robot",
    dependencies=[Depends(require_admin)],
)
async def get_robot_ssh_status(robot_id: str = Query(default=DEFAULT_ROBOT_ID)) -> Dict[str, Any]:
    return ssh_session_manager.get_status(robot_id)


@router.delete(
    "/robot/ssh/session",
    tags=TAG_OPS,
    summary="Ngat han phien SSH dang chay nen cua Robot",
    dependencies=[Depends(require_admin)],
)
async def close_robot_ssh_session(robot_id: str = Query(default=DEFAULT_ROBOT_ID)) -> Dict[str, Any]:
    closed = ssh_session_manager.close_session(robot_id)
    return {"closed": closed, "robot_id": robot_id}


async def _forward_session_queue(
    queue: asyncio.Queue,
    websocket: WebSocket,
    stop_event: asyncio.Event,
) -> None:
    """Forward buffered/live SSH events from the persistent session to one WebSocket."""
    while not stop_event.is_set():
        try:
            event = await asyncio.wait_for(queue.get(), timeout=0.5)
            await websocket.send_json(event)
            if event.get("closed"):
                stop_event.set()
                break
        except asyncio.TimeoutError:
            continue
        except Exception:
            stop_event.set()
            break


async def _read_connect_handshake(websocket: WebSocket) -> Dict[str, Any]:
    """Optional first JSON frame carrying user/password/force_new outside URL logs."""
    try:
        raw = await asyncio.wait_for(websocket.receive_text(), timeout=0.6)
        parsed = json.loads(raw)
        if isinstance(parsed, dict) and parsed.get("type") == "connect":
            return parsed
    except Exception:
        pass
    return {}


@router.websocket("/robot/ssh/ws")
async def robot_ssh_websocket(
    websocket: WebSocket,
    token: Optional[str] = Query(default=None),
    robot_id: str = Query(default=DEFAULT_ROBOT_ID),
    host: Optional[str] = Query(default=None),
) -> None:
    """Interactive persistent Admin Web SSH WebSocket bridged to Raspberry Pi 5."""
    await websocket.accept()
    if not settings.ENABLE_WEB_SSH:
        await websocket.send_json({"type": "error", "code": "WEB_SSH_DISABLED", "message": "Web SSH dang bi tat trong cau hinh."})
        await websocket.close(code=4403, reason="WEB_SSH_DISABLED")
        return

    admin_user, auth_err = await _authenticate_admin_ws(token)
    if not admin_user:
        await websocket.send_json({"type": "error", "code": "AUTH_ERROR", "message": auth_err or "Khong co quyen Admin."})
        await websocket.close(code=4401, reason="ADMIN_AUTH_REQUIRED")
        return

    handshake = await _read_connect_handshake(websocket)
    try:
        target_host, target_port, target_user = await _resolve_robot_target(
            robot_id,
            handshake.get("host") or host,
            handshake.get("user"),
        )
    except ValueError as exc:
        await websocket.send_json({"type": "error", "code": "MISSING_ROBOT_HOST", "message": str(exc)})
        await websocket.close(code=4400, reason="MISSING_ROBOT_HOST")
        return
    ssh_password = handshake.get("password") or None
    force_new = bool(handshake.get("force_new"))

    await websocket.send_json({
        "type": "status",
        "connected": False,
        "host": target_host,
        "user": target_user,
        "message": f"Dang ket noi SSH toi {target_user}@{target_host}:{target_port}...",
    })

    session = None
    loop = asyncio.get_running_loop()
    queue: Optional[asyncio.Queue] = None
    stop_event = asyncio.Event()
    reader_task: Optional[asyncio.Task] = None

    try:
        session, reused = await asyncio.to_thread(
            ssh_session_manager.get_or_create,
            robot_id,
            host=target_host,
            port=target_port,
            user=target_user,
            password=ssh_password,
            force_new=force_new,
            timeout=8.0,
        )
        history, queue = session.subscribe(loop)
        logger.info(
            "Admin '%s' %s Web SSH session for %s (%s@%s:%s)",
            admin_user,
            "re-attached to" if reused else "opened",
            robot_id,
            target_user,
            target_host,
            target_port,
        )
        if history:
            await websocket.send_json({"type": "history", "data": history})
        await websocket.send_json({
            "type": "status",
            "connected": True,
            "reused": reused,
            "host": target_host,
            "user": target_user,
            "message": (
                f"Da noi lai phien SSH dang chay nen ({target_user}@{target_host})."
                if reused
                else f"Da ket noi SSH thanh cong toi {target_user}@{target_host}."
            ),
        })

        reader_task = asyncio.create_task(_forward_session_queue(queue, websocket, stop_event))
        while not stop_event.is_set():
            raw = await websocket.receive_text()
            try:
                msg = json.loads(raw)
            except ValueError:
                msg = {"type": "input", "data": raw}
            msg_type = msg.get("type")
            if msg_type == "input" and isinstance(msg.get("data"), str):
                await asyncio.to_thread(session.send_input, msg["data"])
            elif msg_type == "resize":
                cols = max(40, min(240, int(msg.get("cols", 110))))
                rows = max(12, min(80, int(msg.get("rows", 30))))
                await asyncio.to_thread(session.resize, cols, rows)
            elif msg_type == "disconnect":
                ssh_session_manager.close_session(robot_id)
                break
            elif msg_type == "close":
                # Detach WebSocket only; keep persistent SSH session alive in background.
                break
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        err_name = type(exc).__name__
        logger.warning("Web SSH session error (%s@%s): %s: %s", target_user, target_host, err_name, exc)
        is_auth = "Authentication" in err_name or "Auth" in err_name
        hint = (
            f"Can mat khau hoac SSH key cho {target_user}@{target_host}. Nhap mat khau Pi 5 o thanh ket noi phia tren."
            if is_auth
            else f"Khong the ket noi SSH toi {target_user}@{target_host}:{target_port} ({err_name}: {exc}). Kiem tra Pi 5 da bat va co mang chua."
        )
        try:
            await websocket.send_json({
                "type": "error",
                "code": "SSH_AUTH_REQUIRED" if is_auth else err_name,
                "message": hint,
            })
        except Exception:
            pass
    finally:
        stop_event.set()
        if reader_task:
            reader_task.cancel()
        if session is not None and queue is not None:
            session.unsubscribe(loop, queue)
        try:
            await websocket.close()
        except Exception:
            pass
