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
from app.core.database import AsyncSessionLocal, get_db
from app.core.security import decode_access_token
from app.interceptors import RouteInterceptor
from app.models.logging import ActorTypeEnum, LogCategoryEnum, LogLevelEnum
from app.repositories import RobotRepository, StaffRepository, get_robot_repository
from app.repositories.robot_repository import DEFAULT_ROBOT_ID
from app.services.hardware.pi5_config_service import (
    Pi5ConfigUpdate,
    apply_pi5_config,
    fetch_pi5_config,
)
from app.services.hardware.pi5_wifi_service import (
    Pi5WifiAddProfileRequest,
    Pi5WifiConnectRequest,
    Pi5WifiPriorityUpdateRequest,
    add_pi5_wifi_profile,
    delete_pi5_wifi_profile,
    scan_pi5_wifi,
    switch_pi5_wifi,
    update_pi5_wifi_priority,
)
from app.services.hardware.pi5_ssh_service import (
    normalize_mac,
    probe_pi5_connection,
)
from app.services.hardware.pi5_ssh_session_manager import ssh_session_manager
from app.services.logger_service import audit, log_event, query_logs_async
from sqlalchemy.ext.asyncio import AsyncSession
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
)
async def verify_robot_connection(
    payload: RobotVerifyConnectionRequest,
    repo: RobotRepository = Depends(get_robot_repository),
    current_user=Depends(require_admin),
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
    is_online = bool(probe["online"])
    robot.is_online = is_online
    if is_online:
        robot.last_heartbeat = now
        if (robot.status or "").upper() == "OFFLINE":
            robot.status = "IDLE"
        if payload.sync_to_profile:
            if payload.ip_address:
                robot.ip_address = target_host
            if probe.get("detected_mac") and not robot.mac_address:
                existing_owner = await repo.get_by_mac(probe["detected_mac"])
                if not existing_owner or existing_owner.id == robot.id:
                    robot.mac_address = probe["detected_mac"]
                else:
                    probe["message"] = (
                        f"{probe.get('message', '')} (Lưu ý: MAC {probe['detected_mac']} đã thuộc robot {existing_owner.code})"
                    ).strip()
            if probe.get("serial_number") and (not robot.serial_number or robot.serial_number.startswith("SN-HCR-")):
                robot.serial_number = probe["serial_number"]
    else:
        robot.status = "OFFLINE"
    robot.updated_at = now
    await repo.commit()
    await repo.refresh(robot)

    actor_id = getattr(current_user, "username", None) or getattr(current_user, "id", "admin")
    log_level = LogLevelEnum.INFO if (is_online and probe.get("mac_matched") is not False) else LogLevelEnum.WARNING
    log_event(
        level=log_level,
        category=LogCategoryEnum.ROBOT,
        event_type="PI5_VERIFY_CONNECTION",
        module="operations.robot_ssh",
        message=(
            f"[{robot.code}] Kiểm tra kết nối Pi 5 ({target_host}): "
            f"{'ONLINE' if is_online else 'OFFLINE'}"
            + (f" · {probe['latency_ms']}ms" if probe.get("latency_ms") is not None else "")
            + (f" · MAC={probe['detected_mac']}" if probe.get("detected_mac") else "")
            + (" · KHỚP MAC" if probe.get("mac_matched") is True else (" · SAI MAC" if probe.get("mac_matched") is False else ""))
        ),
        actor_type=ActorTypeEnum.ADMIN,
        actor_id=str(actor_id),
        robot_id=robot.id,
        metadata={
            "host": target_host,
            "online": is_online,
            "latency_ms": probe.get("latency_ms"),
            "expected_mac": probe.get("expected_mac"),
            "detected_mac": probe.get("detected_mac"),
            "mac_matched": probe.get("mac_matched"),
            "verified": probe.get("verified"),
            "hostname": probe.get("hostname"),
        },
    )

    return {
        **probe,
        "robot_id": robot.id,
        "status": robot.status,
        "saved_mac_address": robot.mac_address,
        "saved_ip_address": robot.ip_address,
        "saved_serial_number": robot.serial_number,
        "is_online": robot.is_online,
    }


@router.get(
    "/robot/pi-config",
    tags=TAG_OPS,
    summary="Đọc cấu hình phần cứng & runtime trực tiếp từ Raspberry Pi 5 của từng robot",
)
async def get_robot_pi_config(
    robot_id: str = Query(default=DEFAULT_ROBOT_ID),
    repo: RobotRepository = Depends(get_robot_repository),
    current_user=Depends(require_admin),
) -> Dict[str, Any]:
    robot = await repo.get_by_id_or_code(robot_id)
    if not robot and robot_id in (DEFAULT_ROBOT_ID, "hc_pi5_01"):
        robot = await repo.ensure_default_robot()
    if not robot:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Không tìm thấy robot '{robot_id}'")

    target_host = (robot.ip_address or "").strip()
    if not target_host and robot.id == DEFAULT_ROBOT_ID:
        target_host = settings.PI5_SSH_HOST.strip()
    if not target_host:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Chưa cấu hình địa chỉ IP Pi 5 cho robot này.")

    res = await asyncio.to_thread(fetch_pi5_config, target_host)
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    robot.is_online = bool(res.get("ok"))
    if res.get("ok"):
        robot.last_heartbeat = now
        if (robot.status or "").upper() == "OFFLINE":
            robot.status = "IDLE"
    else:
        robot.status = "OFFLINE"
    robot.updated_at = now
    await repo.commit()

    return {
        **res,
        "robot_id": robot.id,
        "robot_code": robot.code,
        "robot_mac": robot.mac_address,
        "is_online": robot.is_online,
    }


@router.put(
    "/robot/pi-config",
    tags=TAG_OPS,
    summary="Cập nhật & đẩy cấu hình từ Web xuống trực tiếp Raspberry Pi 5 và ghi log kiểm chứng",
)
async def update_robot_pi_config(
    payload: Pi5ConfigUpdate,
    robot_id: str = Query(default=DEFAULT_ROBOT_ID),
    repo: RobotRepository = Depends(get_robot_repository),
    current_user=Depends(require_admin),
) -> Dict[str, Any]:
    robot = await repo.get_by_id_or_code(robot_id)
    if not robot and robot_id in (DEFAULT_ROBOT_ID, "hc_pi5_01"):
        robot = await repo.ensure_default_robot()
    if not robot:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Không tìm thấy robot '{robot_id}'")

    updates = payload.model_dump(exclude_none=True)
    if not updates:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Chưa có tham số cấu hình nào thay đổi.")

    target_host = (robot.ip_address or "").strip()
    if not target_host and robot.id == DEFAULT_ROBOT_ID:
        target_host = settings.PI5_SSH_HOST.strip()
    if not target_host:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Chưa cấu hình địa chỉ IP Pi 5 cho robot này.")

    # Đọc snapshot trước khi ghi để log rõ before -> after
    before_res = await asyncio.to_thread(fetch_pi5_config, target_host)
    before_cfg = before_res.get("config") if isinstance(before_res.get("config"), dict) else {}

    res = await asyncio.to_thread(apply_pi5_config, target_host, updates)
    after_cfg = res.get("config") if isinstance(res.get("config"), dict) else {}

    actor_id = str(getattr(current_user, "username", None) or getattr(current_user, "id", "admin"))
    actor_name = str(getattr(current_user, "full_name", None) or actor_id)
    before_diff = {k: before_cfg.get(k) for k in updates.keys() if k in before_cfg}
    after_diff = {k: after_cfg.get(k, updates[k]) for k in updates.keys()}
    diff_text = ", ".join(
        f"{k}: {before_diff.get(k)} → {after_diff.get(k)}"
        if k in before_diff
        else f"{k}={after_diff.get(k)}"
        for k in updates.keys()
    )

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    if res.get("ok"):
        robot.is_online = True
        robot.last_heartbeat = now
        if (robot.status or "").upper() == "OFFLINE":
            robot.status = "IDLE"
        robot.updated_at = now
        await repo.commit()

        runtime_list = res.get("runtime_applied") or []
        summary_msg = (
            f"[{robot.code} · {target_host}] Đã đẩy cấu hình xuống Pi 5 ({res.get('transport')} · "
            f"{res.get('latency_ms')}ms · Verified): {diff_text}"
            + (f" | Hot-applied: {', '.join(runtime_list)}" if runtime_list else "")
        )
        audit(
            action="UPDATE",
            resource_type="PI5_CONFIG",
            resource_id=robot.id,
            actor_type=ActorTypeEnum.ADMIN,
            actor_id=actor_id,
            actor_name=actor_name,
            before_state=before_diff,
            after_state=after_diff,
        )
        log_event(
            level=LogLevelEnum.INFO,
            category=LogCategoryEnum.ROBOT,
            event_type="PI5_CONFIG_APPLIED",
            module="operations.robot_ssh",
            message=summary_msg,
            actor_type=ActorTypeEnum.ADMIN,
            actor_id=actor_id,
            robot_id=robot.id,
            metadata={
                "host": target_host,
                "mac": robot.mac_address,
                "pi_hostname": res.get("hostname"),
                "pi_macs": res.get("mac_addresses") or {},
                "transport": res.get("transport"),
                "latency_ms": res.get("latency_ms"),
                "verified_from_disk": res.get("verified_from_disk"),
                "runtime_applied": runtime_list,
                "before": before_diff,
                "after": after_diff,
            },
        )
        return {
            **res,
            "robot_id": robot.id,
            "robot_code": robot.code,
            "robot_mac": robot.mac_address,
            "before": before_diff,
            "after": after_diff,
            "log_entry": {
                "timestamp": datetime.now(timezone.utc).isoformat(),
                "level": "INFO",
                "event_type": "PI5_CONFIG_APPLIED",
                "actor_id": actor_id,
                "robot_id": robot.id,
                "message": summary_msg,
                "metadata": {
                    "transport": res.get("transport"),
                    "latency_ms": res.get("latency_ms"),
                    "verified_from_disk": res.get("verified_from_disk"),
                    "runtime_applied": runtime_list,
                    "pi_hostname": res.get("hostname"),
                },
            },
        }

    robot.is_online = False
    robot.status = "OFFLINE"
    robot.updated_at = now
    await repo.commit()

    err_msg = f"[{robot.code} · {target_host}] Đẩy cấu hình Pi 5 THẤT BẠI ({diff_text}): {res.get('error')}"
    log_event(
        level=LogLevelEnum.ERROR,
        category=LogCategoryEnum.ROBOT,
        event_type="PI5_CONFIG_FAILED",
        module="operations.robot_ssh",
        message=err_msg,
        actor_type=ActorTypeEnum.ADMIN,
        actor_id=actor_id,
        robot_id=robot.id,
        metadata={"host": target_host, "attempted": updates, "error": res.get("error")},
    )
    raise HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail=res.get("error") or "Không thể đẩy cấu hình xuống Raspberry Pi 5.",
    )


@router.get(
    "/robot/wifi",
    tags=TAG_OPS,
    summary="Quét toàn bộ Wi-Fi xung quanh và các profile Wi-Fi đã lưu (kèm độ ưu tiên) trên Raspberry Pi 5",
)
async def get_robot_wifi_networks(
    robot_id: str = Query(default=DEFAULT_ROBOT_ID),
    rescan: bool = Query(default=True),
    repo: RobotRepository = Depends(get_robot_repository),
    current_user=Depends(require_admin),
) -> Dict[str, Any]:
    robot = await repo.get_by_id_or_code(robot_id)
    if not robot and robot_id in (DEFAULT_ROBOT_ID, "hc_pi5_01"):
        robot = await repo.ensure_default_robot()
    if not robot:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Không tìm thấy robot '{robot_id}'")

    target_host = (robot.ip_address or "").strip()
    if not target_host and robot.id == DEFAULT_ROBOT_ID:
        target_host = settings.PI5_SSH_HOST.strip()
    if not target_host:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Chưa cấu hình địa chỉ IP Pi 5 cho robot này.")

    try:
        res = await asyncio.to_thread(scan_pi5_wifi, target_host, rescan=rescan)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Không thể quét danh sách Wi-Fi từ Pi 5 ({target_host}): {exc}",
        ) from exc

    return {
        **res,
        "robot_id": robot.id,
        "robot_code": robot.code,
    }


@router.post(
    "/robot/wifi/profiles",
    tags=TAG_OPS,
    summary="Lưu sẵn một mạng Wi-Fi ở xa vào NetworkManager trên Pi 5 mà không làm ngắt mạng hiện tại",
)
async def add_robot_wifi_profile(
    payload: Pi5WifiAddProfileRequest,
    robot_id: str = Query(default=DEFAULT_ROBOT_ID),
    repo: RobotRepository = Depends(get_robot_repository),
    current_user=Depends(require_admin),
) -> Dict[str, Any]:
    robot = await repo.get_by_id_or_code(robot_id)
    if not robot and robot_id in (DEFAULT_ROBOT_ID, "hc_pi5_01"):
        robot = await repo.ensure_default_robot()
    if not robot:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Không tìm thấy robot '{robot_id}'")

    target_host = (robot.ip_address or "").strip()
    if not target_host and robot.id == DEFAULT_ROBOT_ID:
        target_host = settings.PI5_SSH_HOST.strip()
    if not target_host:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Chưa cấu hình địa chỉ IP Pi 5 cho robot này.")

    try:
        res = await asyncio.to_thread(
            add_pi5_wifi_profile,
            target_host,
            ssid=payload.ssid,
            security=payload.security,
            password=payload.password,
            connection_name=payload.connection_name,
            priority=payload.priority,
            autoconnect=payload.autoconnect,
            hidden=payload.hidden,
        )
    except Exception as exc:
        msg = str(exc)
        code = status.HTTP_409_CONFLICT if "đã tồn tại" in msg else status.HTTP_503_SERVICE_UNAVAILABLE
        raise HTTPException(status_code=code, detail=msg) from exc

    actor_id = str(getattr(current_user, "username", None) or getattr(current_user, "id", "admin"))
    actor_name = str(getattr(current_user, "full_name", None) or actor_id)
    audit(
        action="CREATE",
        resource_type="PI5_WIFI_PROFILE",
        resource_id=robot.id,
        actor_type=ActorTypeEnum.ADMIN,
        actor_id=actor_id,
        actor_name=actor_name,
        after_state={
            "ssid": res.get("ssid"),
            "connection_name": res.get("connection_name"),
            "security": res.get("security"),
            "priority": res.get("priority"),
            "hidden": res.get("hidden"),
        },
    )
    log_event(
        level=LogLevelEnum.INFO,
        category=LogCategoryEnum.ROBOT,
        event_type="PI5_WIFI_PROFILE_ADDED",
        module="operations.robot_ssh",
        message=(
            f"[{robot.code} · {target_host}] Đã lưu sẵn Wi-Fi '{res.get('ssid')}' "
            f"(profile='{res.get('connection_name')}', priority={res.get('priority')})"
        ),
        actor_type=ActorTypeEnum.ADMIN,
        actor_id=actor_id,
        robot_id=robot.id,
        metadata={
            "host": target_host,
            "ssid": res.get("ssid"),
            "connection_name": res.get("connection_name"),
            "priority": res.get("priority"),
        },
    )

    return {
        **res,
        "robot_id": robot.id,
        "robot_code": robot.code,
    }


@router.delete(
    "/robot/wifi/profiles",
    tags=TAG_OPS,
    summary="Xóa một profile Wi-Fi đã lưu trên Pi 5 (chặn xóa mạng đang kết nối)",
)
async def remove_robot_wifi_profile(
    robot_id: str = Query(default=DEFAULT_ROBOT_ID),
    connection_name: str = Query(..., min_length=1, max_length=128),
    uuid: Optional[str] = Query(default=None, max_length=128),
    repo: RobotRepository = Depends(get_robot_repository),
    current_user=Depends(require_admin),
) -> Dict[str, Any]:
    robot = await repo.get_by_id_or_code(robot_id)
    if not robot and robot_id in (DEFAULT_ROBOT_ID, "hc_pi5_01"):
        robot = await repo.ensure_default_robot()
    if not robot:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Không tìm thấy robot '{robot_id}'")

    target_host = (robot.ip_address or "").strip()
    if not target_host and robot.id == DEFAULT_ROBOT_ID:
        target_host = settings.PI5_SSH_HOST.strip()
    if not target_host:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Chưa cấu hình địa chỉ IP Pi 5 cho robot này.")

    try:
        res = await asyncio.to_thread(
            delete_pi5_wifi_profile,
            target_host,
            connection_name=connection_name,
            uuid=uuid,
        )
    except Exception as exc:
        msg = str(exc)
        code = status.HTTP_409_CONFLICT if "đang kết nối" in msg else status.HTTP_503_SERVICE_UNAVAILABLE
        raise HTTPException(status_code=code, detail=msg) from exc

    actor_id = str(getattr(current_user, "username", None) or getattr(current_user, "id", "admin"))
    actor_name = str(getattr(current_user, "full_name", None) or actor_id)
    audit(
        action="DELETE",
        resource_type="PI5_WIFI_PROFILE",
        resource_id=robot.id,
        actor_type=ActorTypeEnum.ADMIN,
        actor_id=actor_id,
        actor_name=actor_name,
        before_state={"connection_name": connection_name, "uuid": uuid},
    )
    log_event(
        level=LogLevelEnum.INFO,
        category=LogCategoryEnum.ROBOT,
        event_type="PI5_WIFI_PROFILE_DELETED",
        module="operations.robot_ssh",
        message=f"[{robot.code} · {target_host}] Đã xóa profile Wi-Fi '{connection_name}' khỏi Pi 5.",
        actor_type=ActorTypeEnum.ADMIN,
        actor_id=actor_id,
        robot_id=robot.id,
        metadata={"host": target_host, "connection_name": connection_name, "uuid": uuid},
    )

    return {
        **res,
        "robot_id": robot.id,
        "robot_code": robot.code,
    }


@router.put(
    "/robot/wifi/priority",
    tags=TAG_OPS,
    summary="Cập nhật độ ưu tiên tự kết nối (autoconnect-priority) cho một mạng Wi-Fi đã lưu trên Pi 5",
)
async def set_robot_wifi_priority(
    payload: Pi5WifiPriorityUpdateRequest,
    robot_id: str = Query(default=DEFAULT_ROBOT_ID),
    repo: RobotRepository = Depends(get_robot_repository),
    current_user=Depends(require_admin),
) -> Dict[str, Any]:
    robot = await repo.get_by_id_or_code(robot_id)
    if not robot and robot_id in (DEFAULT_ROBOT_ID, "hc_pi5_01"):
        robot = await repo.ensure_default_robot()
    if not robot:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Không tìm thấy robot '{robot_id}'")

    target_host = (robot.ip_address or "").strip()
    if not target_host and robot.id == DEFAULT_ROBOT_ID:
        target_host = settings.PI5_SSH_HOST.strip()
    if not target_host:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Chưa cấu hình địa chỉ IP Pi 5 cho robot này.")

    try:
        res = await asyncio.to_thread(
            update_pi5_wifi_priority,
            target_host,
            connection_name=payload.connection_name,
            priority=payload.priority,
            autoconnect=payload.autoconnect,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Không thể cập nhật độ ưu tiên Wi-Fi trên Pi 5 ({target_host}): {exc}",
        ) from exc

    actor_id = str(getattr(current_user, "username", None) or getattr(current_user, "id", "admin"))
    actor_name = str(getattr(current_user, "full_name", None) or actor_id)
    audit(
        action="UPDATE",
        resource_type="PI5_WIFI_PRIORITY",
        resource_id=robot.id,
        actor_type=ActorTypeEnum.ADMIN,
        actor_id=actor_id,
        actor_name=actor_name,
        after_state={
            "connection_name": payload.connection_name,
            "priority": payload.priority,
            "autoconnect": payload.autoconnect,
        },
    )
    log_event(
        level=LogLevelEnum.INFO,
        category=LogCategoryEnum.ROBOT,
        event_type="PI5_WIFI_PRIORITY_UPDATED",
        module="operations.robot_ssh",
        message=(
            f"[{robot.code} · {target_host}] Cập nhật Wi-Fi '{payload.connection_name}': "
            f"priority={payload.priority}, autoconnect={payload.autoconnect}"
        ),
        actor_type=ActorTypeEnum.ADMIN,
        actor_id=actor_id,
        robot_id=robot.id,
        metadata={"host": target_host, "connection_name": payload.connection_name, "priority": payload.priority},
    )

    return {
        **res,
        "robot_id": robot.id,
        "robot_code": robot.code,
    }


@router.post(
    "/robot/wifi/connect",
    tags=TAG_OPS,
    summary="Chuyển đổi Wi-Fi trên Raspberry Pi 5 (chạy nền an toàn kèm nâng độ ưu tiên & Auto-Rollback)",
)
async def connect_robot_wifi(
    payload: Pi5WifiConnectRequest,
    robot_id: str = Query(default=DEFAULT_ROBOT_ID),
    repo: RobotRepository = Depends(get_robot_repository),
    current_user=Depends(require_admin),
) -> Dict[str, Any]:
    robot = await repo.get_by_id_or_code(robot_id)
    if not robot and robot_id in (DEFAULT_ROBOT_ID, "hc_pi5_01"):
        robot = await repo.ensure_default_robot()
    if not robot:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Không tìm thấy robot '{robot_id}'")

    target_host = (robot.ip_address or "").strip()
    if not target_host and robot.id == DEFAULT_ROBOT_ID:
        target_host = settings.PI5_SSH_HOST.strip()
    if not target_host:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Chưa cấu hình địa chỉ IP Pi 5 cho robot này.")

    try:
        res = await asyncio.to_thread(
            switch_pi5_wifi,
            target_host,
            ssid=payload.ssid,
            password=payload.password,
            connection_name=payload.connection_name,
            make_highest_priority=payload.make_highest_priority,
            target_priority=payload.target_priority,
            auto_rollback=payload.auto_rollback,
            rollback_timeout_sec=payload.rollback_timeout_sec,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Không thể gửi lệnh chuyển Wi-Fi tới Pi 5 ({target_host}): {exc}",
        ) from exc

    actor_id = str(getattr(current_user, "username", None) or getattr(current_user, "id", "admin"))
    actor_name = str(getattr(current_user, "full_name", None) or actor_id)
    audit(
        action="UPDATE",
        resource_type="PI5_WIFI_SWITCH",
        resource_id=robot.id,
        actor_type=ActorTypeEnum.ADMIN,
        actor_id=actor_id,
        actor_name=actor_name,
        before_state={"ssid": res.get("prev_ssid"), "priority": res.get("prev_priority")},
        after_state={
            "ssid": res.get("target_ssid"),
            "new_priority": res.get("new_priority"),
            "auto_rollback": res.get("auto_rollback"),
        },
    )
    log_event(
        level=LogLevelEnum.INFO,
        category=LogCategoryEnum.ROBOT,
        event_type="PI5_WIFI_SWITCH_REQUESTED",
        module="operations.robot_ssh",
        message=(
            f"[{robot.code} · {target_host}] Chuyển Wi-Fi: {res.get('prev_ssid') or 'N/A'} → "
            f"{res.get('target_ssid')} (priority={res.get('new_priority')}, auto_rollback={res.get('auto_rollback')})"
        ),
        actor_type=ActorTypeEnum.ADMIN,
        actor_id=actor_id,
        robot_id=robot.id,
        metadata={
            "host": target_host,
            "prev_ssid": res.get("prev_ssid"),
            "target_ssid": res.get("target_ssid"),
            "new_priority": res.get("new_priority"),
            "auto_rollback": res.get("auto_rollback"),
        },
    )

    return {
        **res,
        "robot_id": robot.id,
        "robot_code": robot.code,
    }


@router.get(
    "/robot/logs",
    tags=TAG_OPS,
    summary="Lấy nhật ký kết nối, xác thực MAC, cấu hình Pi 5 và đổi map của một robot",
    dependencies=[Depends(require_admin)],
)
async def get_robot_activity_logs(
    robot_id: str = Query(default=DEFAULT_ROBOT_ID),
    limit: int = Query(default=30, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    res = await query_logs_async(
        db=db,
        skip=0,
        limit=limit,
        category="ROBOT",
        robot_id=robot_id,
    )
    items = [
        {
            "id": item.id,
            "timestamp": item.timestamp.isoformat() if item.timestamp else None,
            "level": item.level.value if hasattr(item.level, "value") else str(item.level),
            "event_type": item.event_type,
            "actor_id": item.actor_id,
            "robot_id": item.robot_id,
            "message": item.message,
            "metadata": item.metadata_payload or {},
        }
        for item in res["items"]
    ]
    return {"robot_id": robot_id, "total": res["total"], "items": items}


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
