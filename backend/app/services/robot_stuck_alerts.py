"""Centralized Robot Stuck Alert service -> persists DB notification and broadcasts realtime to Admin.

Triggered from any of the robot's navigation stacks:
1. Raspberry Pi 5 standalone navigation / exploration (via MQTT `hcrobot/{id}/alert` QoS 1 or HTTP fallback)
2. ROS 2 / Nav2 Workflow Executor (`ROBOT_STUCK` event or obstacle-related `FAILED`)
3. ROS 2 Frontier Explorer (`BLOCKED` state when stuck during auto-mapping)
4. Direct HTTP endpoint `POST /api/v1/operations/robot/stuck-alert`

Includes per-(robot, source) cooldown deduplication so a stuck robot does not flood Admin's notifications.
"""

from __future__ import annotations

import asyncio
import logging
import threading
import time
from typing import Any, Mapping, Optional

from sqlalchemy import select

from app.models.robot import Robot
from app.repositories.robot_repository import DEFAULT_ROBOT_ID

logger = logging.getLogger("RobotStuckAlerts")

DEFAULT_COOLDOWN_SECONDS = 60.0

_SOURCE_LABELS: dict[str, str] = {
    "pi5_nav": "Pi 5 tự hành",
    "pi5_explore": "Pi 5 tự quét bản đồ",
    "pi5_safety": "Khóa an toàn Pi 5",
    "workflow": "Workflow Nav2",
    "frontier_explorer": "Tự quét bản đồ ROS 2",
    "mqtt": "MQTT Robot",
    "robot": "Robot",
}

_lock = threading.Lock()
_last_sent_at: dict[tuple[str, str], float] = {}
_main_loop: Optional[asyncio.AbstractEventLoop] = None


def set_event_loop(loop: Optional[asyncio.AbstractEventLoop]) -> None:
    """Register FastAPI's asyncio loop so background threads (e.g. MQTT) can dispatch async alerts."""
    global _main_loop
    with _lock:
        _main_loop = loop


def reset_stuck_cooldown() -> None:
    """Clear cooldown memory (useful for unit tests or after manual intervention)."""
    with _lock:
        _last_sent_at.clear()


def _check_and_mark_cooldown(robot_key: str, source: str, cooldown_sec: float) -> bool:
    """Return True if alert is allowed (not in cooldown), and record timestamp."""
    if cooldown_sec <= 0:
        return True
    now = time.monotonic()
    key = (robot_key, source)
    with _lock:
        prev = _last_sent_at.get(key)
        if prev is not None and (now - prev) < cooldown_sec:
            return False
        _last_sent_at[key] = now
        return True


def _format_pose(pose: Optional[Mapping[str, Any]]) -> str:
    if not isinstance(pose, Mapping):
        return ""
    x = pose.get("x")
    y = pose.get("y")
    if x is None or y is None:
        return ""
    try:
        x_val = float(x)
        y_val = float(y)
    except (TypeError, ValueError):
        return ""
    yaw = pose.get("yaw")
    if yaw is not None:
        try:
            return f"tọa độ ({x_val:.2f}m, {y_val:.2f}m, góc {float(yaw):.0f}°)"
        except (TypeError, ValueError):
            pass
    return f"tọa độ ({x_val:.2f}m, {y_val:.2f}m)"


def _format_clearances(details: Optional[Mapping[str, Any]]) -> str:
    if not isinstance(details, Mapping):
        return ""
    parts: list[str] = []
    for key, label in (("front_cm", "trước"), ("rear_cm", "sau"), ("left_cm", "trái"), ("right_cm", "phải")):
        val = details.get(key)
        if val is not None:
            try:
                parts.append(f"{label} {float(val):.0f}cm")
            except (TypeError, ValueError):
                pass
    return f"Khoảng hở: {', '.join(parts)}." if parts else ""


async def notify_admin_robot_stuck(
    reason: str,
    *,
    robot_id: Optional[str] = None,
    source: str = "robot",
    pose: Optional[Mapping[str, Any]] = None,
    location: Optional[str] = None,
    details: Optional[Mapping[str, Any]] = None,
    request_id: Optional[str] = None,
    sessions: Any = None,
    cooldown_sec: float = DEFAULT_COOLDOWN_SECONDS,
) -> Optional[dict[str, Any]]:
    """Persist an UrgentAlert notification for Admin and push realtime via WebSocket.

    Returns serialized notification metadata if sent, or None if suppressed by cooldown.
    """
    clean_reason = (reason or "").strip() or "Robot không thể di chuyển tiếp do bị vật cản bao quanh."
    clean_source = (source or "robot").strip().lower()
    robot_key = (robot_id or DEFAULT_ROBOT_ID).strip()

    if not _check_and_mark_cooldown(robot_key, clean_source, cooldown_sec):
        logger.debug("Bỏ qua thông báo kẹt trùng trong thời gian cooldown (%s, %s)", robot_key, clean_source)
        return None

    if sessions is None:
        from app.core.database import AsyncSessionLocal
        sessions = AsyncSessionLocal

    from app.api.v1.endpoints.operations.shared import (
        create_department_notification,
        queue_notification_broadcast,
    )

    robot_code = robot_key
    robot_name = "HC-Robot"
    robot_location = (location or "").strip()
    robot_pk = request_id or robot_key

    async with sessions() as db:
        robot = await db.scalar(select(Robot).where(Robot.code == robot_key))
        if robot is None and robot_key != DEFAULT_ROBOT_ID:
            robot = await db.scalar(select(Robot).where(Robot.code == DEFAULT_ROBOT_ID))
        if robot is not None:
            robot_code = robot.code
            robot_name = robot.name or robot_name
            if not robot_location and robot.current_location:
                robot_location = str(robot.current_location)
            if not request_id:
                robot_pk = str(robot.id)

        source_label = _SOURCE_LABELS.get(clean_source, clean_source)
        pose_text = _format_pose(pose)
        clearance_text = _format_clearances(details)

        location_parts = [p for p in (robot_location, pose_text) if p]
        where_text = f" Vị trí: {' · '.join(location_parts)}." if location_parts else ""
        desc_parts = [
            f"{robot_name} ({robot_code}) bị kẹt [{source_label}]: {clean_reason}",
            where_text.strip(),
            clearance_text,
            "Vui lòng kiểm tra hiện trường hoặc mở Bản đồ điều khiển để lái tay robot ra chỗ thoáng.",
        ]
        description = " ".join(p for p in desc_parts if p)
        title = f"[KẸT] Robot {robot_code} bị kẹt cần hỗ trợ"

        notif = await create_department_notification(
            db=db,
            department="Admin",
            title=title,
            description=description,
            request_id=robot_pk,
            request_type="robot_stuck",
            type="UrgentAlert",
            send_realtime=False,
        )
        await db.commit()
        try:
            await db.refresh(notif)
        except Exception:
            pass

    queue_notification_broadcast(notif)
    logger.warning("🚨 Đã gửi thông báo Admin (robot bị kẹt): %s | %s", title, clean_reason)
    return {
        "id": str(notif.id) if getattr(notif, "id", None) is not None else None,
        "department": notif.department,
        "title": notif.title,
        "description": notif.description,
        "type": notif.type,
        "request_type": notif.request_type,
        "source": clean_source,
    }


def schedule_stuck_alert_from_thread(
    reason: str,
    *,
    robot_id: Optional[str] = None,
    source: str = "mqtt",
    pose: Optional[Mapping[str, Any]] = None,
    location: Optional[str] = None,
    details: Optional[Mapping[str, Any]] = None,
    cooldown_sec: float = DEFAULT_COOLDOWN_SECONDS,
) -> bool:
    """Thread-safe dispatcher for MQTT/background threads to invoke notify_admin_robot_stuck."""
    with _lock:
        loop = _main_loop
    if loop is None or loop.is_closed():
        logger.warning("Không gửi được cảnh báo robot kẹt (event loop chưa sẵn sàng): %s", reason)
        return False
    try:
        asyncio.run_coroutine_threadsafe(
            notify_admin_robot_stuck(
                reason,
                robot_id=robot_id,
                source=source,
                pose=pose,
                location=location,
                details=details,
                cooldown_sec=cooldown_sec,
            ),
            loop,
        )
        return True
    except Exception as exc:
        logger.warning("Lỗi lập lịch gửi thông báo robot kẹt tới Admin: %s", exc)
        return False
