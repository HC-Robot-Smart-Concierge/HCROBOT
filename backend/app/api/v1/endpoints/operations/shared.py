import asyncio
import logging
import random
from datetime import datetime
from enum import Enum
from typing import List, Dict, Any, Optional, Union

logger = logging.getLogger(__name__)
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, desc
from app.services.notification_manager import notification_manager
from app.models import (
    Staff,
    ManagementDirective,
    Notification,
    SupportRequest,
    ServiceType,
    Department,
)

# =====================================================================
# TAG CONSTANTS FOR SWAGGER UI DOCS
# =====================================================================

TAG_REC: List[Union[str, Enum]] = ["05. Bộ phận Lễ tân & Đặt phòng (Front Desk & Reception)"]
TAG_BELL: List[Union[str, Enum]] = ["07. Bộ phận Hành lý & Tiền sảnh (Bell Services)"]
TAG_MNT: List[Union[str, Enum]] = ["08. Bộ phận Kỹ thuật & Bảo trì (Facility Maintenance)"]
TAG_ROOM_SERVICE: List[Union[str, Enum]] = ["09. Bộ phận Phục vụ phòng (Room Service)"]
TAG_FB: List[Union[str, Enum]] = TAG_ROOM_SERVICE  # Backward compatibility alias
TAG_HK: List[Union[str, Enum]] = TAG_ROOM_SERVICE  # Backward compatibility alias
TAG_KITCHEN: List[Union[str, Enum]] = ["10. Bộ phận Bếp & Ẩm thực (Kitchen Operations & Menus)"]
TAG_KITCHEN_FOOD_CATALOG: List[Union[str, Enum]] = TAG_KITCHEN
TAG_KITCHEN_MENU: List[Union[str, Enum]] = TAG_KITCHEN
TAG_KITCHEN_BOOKING: List[Union[str, Enum]] = TAG_KITCHEN
TAG_REST_BOOKING: List[Union[str, Enum]] = TAG_KITCHEN
TAG_REST_FOOD_CATALOG: List[Union[str, Enum]] = TAG_KITCHEN
TAG_REST_MENU: List[Union[str, Enum]] = TAG_KITCHEN
TAG_REST: List[Union[str, Enum]] = TAG_KITCHEN  # Backward compatibility alias
TAG_TAXI: List[Union[str, Enum]] = ["11. Bộ phận Đặt xe & Vận chuyển (Taxi & Transportation)"]
TAG_CONCIERGE: List[Union[str, Enum]] = ["12. Bộ phận Trợ lý Concierge & Live Call (Concierge & Live Support)"]
TAG_STAFF: List[Union[str, Enum]] = ["13. Quản lý Phòng ban & Tài khoản (Departments & Accounts)"]
TAG_ACCOUNT: List[Union[str, Enum]] = TAG_STAFF
TAG_OPS: List[Union[str, Enum]] = ["14. Quản lý Chung & Điều phối Nghiệp vụ (Operations & Directives)"]
TAG_ADMIN: List[Union[str, Enum]] = ["15. Trung tâm Điều hành & Quản trị (Admin & Human Support)"]
TAG_NOTIF: List[Union[str, Enum]] = ["16. Thông báo Hệ thống (Notifications)"]

COMPLETED_REQUEST_STATUSES = frozenset({
    "completed", "delivered", "done", "resolved", "closed", "hoàn tất", "hoàn thành",
})
_REQUEST_DEPARTMENTS = {
    "RECEPTION": "Reception",
    "ROOMSERVICE": "Room Service",
    "ROOM-SERVICE": "Room Service",
    "HOUSEKEEPING": "Room Service",
    "FB": "Room Service",
    "KITCHEN": "Kitchen",
    "BELL": "Bell Services",
    "BELL-SERVICES": "Bell Services",
    "LUGGAGE": "Bell Services",
    "MAINTENANCE": "Maintenance",
    "TAXI": "Taxi",
    "CONCIERGE": "Concierge",
    "EXECUTIVE": "Executive",
}



async def create_department_notification(
    db: AsyncSession,
    department: str,
    title: str,
    description: str,
    request_id: Optional[str] = None,
    request_type: Optional[str] = None,
    type: str = "Request",
    *,
    send_realtime: bool = True,
) -> Notification:
    """Creates a persistent department-scoped notification for all department staff."""
    notif = Notification(
        department=department,
        title=title,
        description=description,
        request_id=request_id,
        request_type=request_type,
        type=type,
        is_read=False,
    )
    db.add(notif)
    if not send_realtime:
        return notif
    try:
        await db.flush()
    except Exception:
        pass

    queue_notification_broadcast(notif)
    return notif


def queue_notification_broadcast(notif: Notification) -> None:
    # Broadcast real-time qua WebSocket Hub (không chặn tiến trình DB)
    notif_data = {
        "id": str(notif.id) if notif.id else f"NOTIF-{random.randint(1000, 9999)}",
        "department": notif.department,
        "title": notif.title,
        "description": notif.description,
        "request_id": notif.request_id,
        "request_type": notif.request_type,
        "type": notif.type,
        "is_read": False,
        "created_at": datetime.utcnow().isoformat(),
    }
    asyncio.create_task(
        notification_manager.broadcast_notification(notif_data, department=notif.department)
    )


async def notify_request_completion(
    db: AsyncSession, request: SupportRequest, previous_status: Optional[str]
) -> None:
    status = (request.status or "").strip().lower()
    if status not in COMPLETED_REQUEST_STATUSES or (previous_status or "").strip().lower() in COMPLETED_REQUEST_STATUSES:
        return

    department_id = request.department_id
    department_code = (department_id or "").removeprefix("DEP-").upper()
    department = _REQUEST_DEPARTMENTS.get(department_code)
    if not department and department_id:
        record = await db.get(Department, department_id)
        if record:
            department = _REQUEST_DEPARTMENTS.get(record.code.upper(), record.name)
    if not department:
        service_code = (request.service_type_id or "").removeprefix("ST-").upper()
        department = _REQUEST_DEPARTMENTS.get(service_code, "Admin")

    room = (request.room_number or "").strip()
    location = f"Phòng {room}" if room.isdigit() else room
    description = " · ".join(value for value in (request.title, location) if value)
    await create_department_notification(
        db,
        department=department,
        title=f"Yêu cầu #{request.ticket_code or request.id} đã hoàn tất",
        description=description,
        request_id=request.id,
        request_type=department,
    )


async def _fetch_all_raw_requests(db: AsyncSession) -> List[Dict[str, Any]]:
    """Helper to collect and normalize tasks across all operational tables including SupportRequest."""
    unified = []

    from app.repositories import SupportRequestRepository, DirectiveRepository
    from app.models.hotel import Room

    # 1. Fetch from SupportRequest table (HK, Bell, Taxi, Maintenance, Concierge, Reception)
    try:
        rooms_stmt = select(Room)
        rooms_res = await db.execute(rooms_stmt)
        rooms_map = {r.room_number: r for r in rooms_res.scalars().all()}

        sr_repo = SupportRequestRepository(db)
        sr_res = await sr_repo.list_all_with_relations()
        for sr, st, dep in sr_res:
            dep_code = (dep.code if dep else (st.code if st else "")).upper()
            raw_ticket_str = str(sr.ticket_code or sr.id or "").upper()
            title_lower = (sr.title or "").lower()
            is_svc_req = (
                bool((sr.extra_data or {}).get("is_service_request"))
                or ("dịch vụ phòng" in title_lower)
                or ("dịch vụ phòng" in (sr.description or "").lower())
            )
            if "HOUSEKEEPING" in dep_code:
                dept_label = "Room Service"
                tbl_type = "room_service"
            elif "BELL" in dep_code:
                dept_label = "Bell Services"
                tbl_type = "bell"
            elif (
                "TAXI" in dep_code
                or raw_ticket_str.startswith("TX-")
                or raw_ticket_str.startswith("REQ-TX-")
                or title_lower.startswith("taxi")
            ):
                dept_label = "Taxi"
                tbl_type = "taxi"
            elif "MAINTENANCE" in dep_code:
                dept_label = "Maintenance"
                tbl_type = "maintenance"
            elif "CONCIERGE" in dep_code:
                dept_label = "Concierge"
                tbl_type = "concierge"
            elif "RECEPTION" in dep_code:
                dept_label = "Reception"
                tbl_type = "reception"
            elif "KITCHEN" in dep_code:
                dept_label = "Kitchen"
                tbl_type = "room_service"
            elif "ROOMSERVICE" in dep_code or "ROOM_SERVICE" in dep_code or "FB" in dep_code:
                dept_label = "Room Service" if is_svc_req else "Kitchen"
                tbl_type = "room_service"
            else:
                dept_label = dep.name if dep else (st.name if st else "General")
                tbl_type = "support_request"

            raw_ticket = sr.ticket_code or sr.id
            ticket_display = f"REQ-{raw_ticket}" if not str(raw_ticket).startswith("REQ-") else raw_ticket

            room_str = sr.room_number or "Main Lobby"
            loc_label = f"ROOM {room_str}" if room_str.isdigit() else room_str

            room_obj = rooms_map.get(sr.room_number) if sr.room_number else None
            raw_guest = sr.guest_name
            if not raw_guest or str(raw_guest).lower().strip() in ["quý khách", "hotel guest", "khách lưu trú", "khách", ""]:
                guest_display = (room_obj.current_guest_name if room_obj else None) or raw_guest or "Quý Khách"
            else:
                guest_display = raw_guest

            final_guest_phone = (
                getattr(sr, "guest_phone", None)
                or (sr.extra_data or {}).get("guest_phone")
                or (room_obj.current_guest_phone if room_obj else None)
            )
            final_room_phone = (
                getattr(sr, "room_phone", None)
                or (sr.extra_data or {}).get("room_phone")
                or (room_obj.room_phone if room_obj else None)
                or (f"Ext {sr.room_number}" if sr.room_number else None)
            )

            unified.append({
                "id": ticket_display,
                "raw_id": sr.id,
                "ticket_code": sr.ticket_code or raw_ticket,
                "department": dept_label,
                "table_type": tbl_type,
                "title": sr.title,
                "location": loc_label,
                "guestName": guest_display,
                "guest_name": guest_display,
                "guestPhone": final_guest_phone,
                "guest_phone": final_guest_phone,
                "roomPhone": final_room_phone,
                "room_phone": final_room_phone,
                "status": sr.status or "Pending",
                "time": sr.created_at.strftime("%I:%M %p").lstrip("0") if sr.created_at else "Recent",
                "time_label": sr.created_at.strftime("%H:%M") if sr.created_at else "Recent",
                "assignedTo": sr.assigned_staff_name,
                "assigned_to": sr.assigned_staff_name,
                "assigned_staff_name": sr.assigned_staff_name,
                "assigned_robot": sr.assigned_robot_id,
                "notes": sr.description,
                "description": sr.description,
                "source": sr.source or "From HCRobot",
                "created_at": sr.created_at,
                "items": sr.items or [],
                "total_amount": sr.total_amount or 0,
                "progress": sr.progress or 0,
                "est_completion": sr.est_completion,
                "room_number": sr.room_number,
                "is_service_request": is_svc_req,
                "extra_data": sr.extra_data or {},
            })
    except Exception as e:
        logger.error(f"Error fetching SupportRequests: {e}")

    # 2. Directives from ManagementDirective (Chỉ thị vận hành)
    try:
        dir_repo = DirectiveRepository(db)
        directives = await dir_repo.list_by_department()
        for d in directives:
            unified.append({
                "id": f"REQ-{d.code}",
                "raw_id": d.id,
                "ticket_code": d.code,
                "department": d.department or "Directive",
                "table_type": "directive",
                "title": d.title,
                "location": d.location or "Main Hotel",
                "guestName": "Operations Directive",
                "guest_name": "Operations Directive",
                "priority": d.priority or "NORMAL",
                "status": d.status,
                "time": d.reported_time_label or (d.created_at.strftime("%I:%M %p").lstrip("0") if d.created_at else "Recent"),
                "time_label": d.reported_time_label or (d.created_at.strftime("%H:%M") if d.created_at else "Recent"),
                "assignedTo": d.assigned_staff_name,
                "assigned_to": d.assigned_staff_name,
                "assigned_staff_name": d.assigned_staff_name,
                "assigned_robot": None,
                "notes": d.description,
                "description": d.description,
                "source": f"Admin ({d.created_by})",
                "created_at": d.created_at,
            })
    except Exception as e:
        logger.error(f"Error fetching ManagementDirectives: {e}")


    # Sort all by created_at descending (latest first)
    unified.sort(key=lambda x: x.get("created_at") or datetime.min, reverse=True)
    return unified

