"""Room PIN verification, room directory, check-in and check-out routes."""

import random
import time
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.auth import get_current_user
from app.core.database import get_db
from app.models import SupportRequest
from app.models.hotel import Room
from app.schemas.operations import (
    RoomCheckInRequest,
    RoomInfoResponse,
    RoomPinVerifyRequest,
    RoomPinVerifyResponse,
)
from app.services.ai.constants import is_lost_found_text
from app.services.ai.session_manager import session_manager
from app.services.bell_request_service import (
    BELL_DEPARTMENT_ID,
    BELL_SERVICE_TYPE_ID,
    bell_request_message,
    get_or_create_bell_request,
)
from app.services.maintenance_request_service import (
    duplicate_maintenance_message,
    get_or_create_maintenance_request,
    merged_maintenance_message,
)
from .shared import TAG_REC, create_department_notification

# Anti-bruteforce: Khoa 1 phut (60s) sau 5 lan nhap sai ma PIN
ROOM_PIN_ATTEMPTS: Dict[str, Dict[str, Any]] = {}
PIN_LOCKOUT_MAX_ATTEMPTS = 5
PIN_LOCKOUT_DURATION_SEC = 60

_SKIP_TICKET_ACTIONS = frozenset({
    "chitchat", "conversation", "faq", "unknown",
    "verify_only", "auth_only", "food_menu", "food_order",
    "room_service", "room_service_menu", "amenity_order",
    "taxi", "book_taxi", "taxi_booking",
    "query_order_status", "query_service_status", "query_taxi_status",
})

_NO_TICKET_MSG_ACTIONS = frozenset({
    "taxi", "book_taxi", "taxi_booking",
    "query_order_status", "query_service_status", "query_taxi_status",
    "food_menu", "room_service_menu", "verify_only", "auth_only",
})

router = APIRouter()


async def require_reception_access(user=Depends(get_current_user)):
    if user.default_dashboard not in {"reception", "admin_portal"}:
        raise HTTPException(status_code=403, detail="Reception access required")


def _resolve_kiosk_ticket_routing(action: str, items_text: str) -> Tuple[str, str, str, str, str]:
    act_lower = (action or "").lower()
    if any(k in act_lower for k in ["maintenance", "bảo trì", "sửa", "hong"]):
        return "DEP-MAINTENANCE", "ST-MAINTENANCE", "MN", "Maintenance", "maintenance"
    if any(k in act_lower for k in ["room", "fb", "food", "dining"]):
        return "DEP-ROOMSERVICE", "ST-ROOM-SERVICE", "ORD", "Room Service", "room_service"
    if any(k in act_lower for k in ["bell", "hành lý", "hành lí", "thất lạc", "mất đồ", "quên đồ", "lost"]):
        items_check = f"{act_lower} {items_text.lower()}"
        req_type = "lost_found" if is_lost_found_text(items_check) else "luggage"
        return BELL_DEPARTMENT_ID, BELL_SERVICE_TYPE_ID, "BS", "Bell Services", req_type
    return "DEP-ROOMSERVICE", "ST-ROOM-SERVICE", "RS", "Room Service", "room_service"


async def _complete_room_verification(
    room: Room,
    payload: RoomPinVerifyRequest,
    *,
    db: AsyncSession,
) -> RoomPinVerifyResponse:
    """Finalize room PIN authentication: optionally create/merge SupportRequest, bind session, build response."""
    room_version = room.updated_at
    ticket_code = None
    duplicate = False
    merged = False
    bell_ticket = None
    should_create_ticket = (
        not getattr(payload, "skip_ticket_creation", False)
        and getattr(payload, "create_ticket", True) is not False
        and bool(payload.action)
        and payload.action not in _SKIP_TICKET_ACTIONS
    )

    if should_create_ticket:
        raw_items_or_note = payload.items or payload.note
        dept_id, svc_id, prefix, dept_name_str, req_type_str = _resolve_kiosk_ticket_routing(
            payload.action or "",
            raw_items_or_note or "",
        )
        ticket_code = f"{prefix}-{random.randint(1000, 99999)}"
        items_str = raw_items_or_note or "Yêu cầu dịch vụ phòng qua Robot"
        default_title = f"Yêu cầu từ Robot (Phòng {room.room_number})"
        req_title = (
            f"Báo cáo đồ thất lạc Phòng {room.room_number}: {items_str}"
            if req_type_str == "lost_found"
            else f"Hỗ trợ hành lý Phòng {room.room_number}: {items_str}"
            if dept_id == "DEP-BELL"
            else default_title
        )
        source_label = "Robot Concierge (PIN Verified)"
        new_req = SupportRequest(
            ticket_code=ticket_code,
            title=req_title,
            description=items_str,
            department_id=dept_id,
            service_type_id=svc_id,
            room_id=room.id,
            room_number=room.room_number,
            guest_name=room.current_guest_name or "Hotel Guest",
            source=source_label,
            status="Pending",
            request_type=req_type_str,
        )
        if dept_id == "DEP-MAINTENANCE":
            new_req, created, merged = await get_or_create_maintenance_request(db, new_req)
            duplicate = not created and not merged
            ticket_code = new_req.ticket_code
        elif dept_id == BELL_DEPARTMENT_ID and req_type_str != "lost_found":
            # Notifies Bell Services itself; a repeated open request returns its ticket.
            try:
                new_req, created = await get_or_create_bell_request(
                    db,
                    room_number=room.room_number,
                    description=items_str,
                    source=source_label,
                    guest_name=room.current_guest_name,
                    room_id=room.id,
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            duplicate, bell_ticket, ticket_code = not created, new_req, new_req.ticket_code
        else:
            db.add(new_req)
            await db.flush()

        if not duplicate and not bell_ticket:
            new_order_title = f"Đơn mới #{ticket_code} (Đã xác thực PIN)"
            await create_department_notification(
                db,
                department=dept_name_str,
                title=f"Bổ sung sự cố #{ticket_code}" if merged else new_order_title,
                description=f"Phòng {room.room_number} ({room.current_guest_name}): {items_str}",
                request_id=new_req.id,
                request_type=req_type_str,
            )
        await db.commit()

    session_id = getattr(payload, "session_id", None)
    if session_id:
        session_manager.set_room_authenticated(session_id, room.room_number, room_version)
        session_manager.set_room_number(session_id, room.room_number)

    is_no_ticket = (
        getattr(payload, "skip_ticket_creation", False)
        or not should_create_ticket
        or payload.action in _NO_TICKET_MSG_ACTIONS
    )
    subject = f"phòng {room.room_number}"
    success_msg = (
        f"Xác thực {subject} thành công!"
        if is_no_ticket
        else f"Xác thực {subject} thành công! Yêu cầu đã được chuyển tới bộ phận liên quan."
    )

    return RoomPinVerifyResponse(
        verified=True,
        success=True,
        room_number=room.room_number,
        guest_name=room.current_guest_name,
        ticket_code=ticket_code,
        verification_type="PIN",
        tagCode=room.tag_code,
        duplicate=duplicate,
        merged=merged,
        bell_service=bell_ticket.bell_service if bell_ticket else None,
        service_labels=bell_ticket.service_labels if bell_ticket else None,
        message=(
            bell_request_message(bell_ticket, created=not duplicate) if bell_ticket
            else merged_maintenance_message(ticket_code or "") if merged
            else duplicate_maintenance_message(ticket_code or "") if duplicate else success_msg
        ),
    )


async def _get_room_by_id_or_number(db: AsyncSession, room_id: str) -> Optional[Room]:
    stmt = select(Room).where((Room.id == room_id) | (Room.room_number == room_id)).with_for_update()
    res = await db.execute(stmt)
    return res.scalars().first()


@router.get("/rooms/session", tags=TAG_REC)
async def get_verified_room_session(
    session_id: str = Query(min_length=1, max_length=64),
    db: AsyncSession = Depends(get_db),
):
    return {"room_number": await session_manager.validate_room_session(db, session_id)}


@router.post(
    "/rooms/verify-pin",
    response_model=RoomPinVerifyResponse,
    tags=TAG_REC,
    summary="Xác thực mã PIN phòng của khách đang lưu trú",
)
async def verify_room_pin(
    payload: RoomPinVerifyRequest,
    db: AsyncSession = Depends(get_db),
):
    """
    Kiểm tra phòng đã nhận và đối chiếu mã PIN được cấp khi check-in.
    """
    now_ts = time.time()
    clean_room = payload.room_number.replace("Phòng", "").replace("phòng", "").replace("Room", "").replace("room", "").strip()

    attempt_info = ROOM_PIN_ATTEMPTS.get(clean_room, {"count": 0, "locked_until": 0.0})
    if attempt_info.get("locked_until", 0.0) > now_ts:
        remaining_sec = int(attempt_info["locked_until"] - now_ts) + 1
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Quý khách đã nhập sai mã PIN 5 lần. Hệ thống tạm khóa 1 phút. Quý khách vui lòng thử lại sau ({remaining_sec}s).",
        )

    res = await db.execute(select(Room).where(Room.room_number == clean_room).with_for_update())
    room = res.scalars().first()
    if not room:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Phòng {payload.room_number} không tồn tại trên hệ thống khách sạn.",
        )

    if room.status != "OCCUPIED":
        if payload.session_id:
            await session_manager.validate_room_session(db, payload.session_id)
            session_manager.discard_unverified_room(payload.session_id, room.room_number)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "message": f"Dạ phòng {room.room_number} chưa làm thủ tục nhận phòng. Quý khách vui lòng đến quầy Lễ tân trước khi yêu cầu dịch vụ ạ.",
                "not_checked_in": True,
                "room_number": room.room_number,
                "destination_key": "front_desk",
            },
        )

    entered_pin = (payload.pin or "").strip()
    is_pin_matched = len(entered_pin) == 4 and entered_pin.isdigit() and entered_pin == (room.pin_code or "").strip()

    if not is_pin_matched:
        if payload.session_id:
            session_manager.discard_unverified_room(payload.session_id, room.room_number)
        attempt_info["count"] = attempt_info.get("count", 0) + 1
        if attempt_info["count"] >= PIN_LOCKOUT_MAX_ATTEMPTS:
            attempt_info["locked_until"] = now_ts + PIN_LOCKOUT_DURATION_SEC
            ROOM_PIN_ATTEMPTS[clean_room] = attempt_info
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Quý khách đã nhập sai mã PIN 5 lần. Hệ thống tạm khóa 1 phút. Quý khách vui lòng thử lại sau.",
            )
        ROOM_PIN_ATTEMPTS[clean_room] = attempt_info
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Mã PIN phòng không chính xác. Quý khách vui lòng thử lại sau.",
        )

    ROOM_PIN_ATTEMPTS.pop(clean_room, None)
    return await _complete_room_verification(
        room,
        payload,
        db=db,
    )


@router.get(
    "/rooms",
    response_model=List[RoomInfoResponse],
    tags=TAG_REC,
    dependencies=[Depends(require_reception_access)],
    summary="Danh sách toàn bộ phòng và trạng thái check-in, mã PIN, tagCode",
)
async def list_all_rooms(db: AsyncSession = Depends(get_db)):
    """Trả về danh sách tất cả các phòng để phục vụ Lễ tân quản lý và xem mã PIN/CCCD/tagCode."""
    stmt = select(Room).order_by(Room.room_number)
    rooms = (await db.execute(stmt)).scalars().all()

    valid_rn = {f"{f}{i:02d}" for f in (3, 4) for i in range(1, 11)}
    current_rn = {r.room_number for r in rooms}
    if not rooms or not valid_rn.issubset(current_rn):
        from app.services.rag.room_sync_service import sync_rooms_with_rag

        await sync_rooms_with_rag(db)
        rooms = (await db.execute(stmt)).scalars().all()

    return rooms


@router.post(
    "/rooms/sync-rag",
    tags=TAG_REC,
    dependencies=[Depends(require_reception_access)],
    summary="Đồng bộ danh sách phòng từ file RAG hệ thống (Obsidian Vault)",
)
async def sync_rooms_from_rag_endpoint(db: AsyncSession = Depends(get_db)):
    """Đồng bộ trực tiếp danh sách phòng trong CSDL theo file RAG (301-310, 401-410)."""
    from app.services.rag.room_sync_service import sync_rooms_with_rag

    result = await sync_rooms_with_rag(db)
    return {"message": "Đồng bộ phòng từ file RAG thành công!", "detail": result}


@router.post(
    "/rooms/{room_id}/check-in",
    response_model=RoomInfoResponse,
    tags=TAG_REC,
    dependencies=[Depends(require_reception_access)],
    summary="Lễ tân thực hiện Check-in và cấp mã PIN, tagCode cho phòng",
)
async def check_in_room(
    room_id: str,
    payload: RoomCheckInRequest,
    db: AsyncSession = Depends(get_db),
):
    """
    Thủ tục Check-in phòng:
    - Gán tên khách, số CCCD/Hộ chiếu.
    - Cấp mã PIN từ 4 chữ số cuối của giấy tờ khách.
    - Cấp thẻ phòng NFC (tagCode).
    - Đổi trạng thái phòng thành 'OCCUPIED'.
    """
    room = await _get_room_by_id_or_number(db, room_id)
    if not room:
        raise HTTPException(status_code=404, detail="Không tìm thấy phòng")

    clean_id = (payload.identity_number or "").strip()
    if not clean_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Vui lòng nhập số CCCD / Hộ chiếu của khách để làm thủ tục nhận phòng.",
        )
    if not clean_id.isdigit():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Số CCCD / Hộ chiếu chỉ được chứa các chữ số (0-9).",
        )
    if len(clean_id) < 4:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Số CCCD / Hộ chiếu phải có ít nhất 4 chữ số để tạo mã PIN phòng.",
        )

    room.current_guest_name = payload.guest_name.strip()
    if hasattr(room, "current_guest_phone"):
        room.current_guest_phone = payload.guest_phone.strip() if payload.guest_phone else None
    if hasattr(room, "room_phone"):
        room.room_phone = payload.room_phone.strip() if payload.room_phone else f"Ext {room.room_number}"
    if hasattr(room, "identity_number"):
        room.identity_number = clean_id
    room.pin_code = clean_id[-4:]
    tag_val = payload.tag_code or payload.nfc_card_uid
    if tag_val is not None:
        room.tag_code = tag_val.strip() if tag_val.strip() else None
    room.status = "OCCUPIED"

    await db.flush()
    room_number, room_version = room.room_number, room.updated_at
    await db.commit()
    ROOM_PIN_ATTEMPTS.pop(room_number, None)
    session_manager.revoke_room_sessions(room_number, room_version)
    await db.refresh(room)
    return room


@router.post(
    "/rooms/{room_id}/check-out",
    response_model=RoomInfoResponse,
    tags=TAG_REC,
    dependencies=[Depends(require_reception_access)],
    summary="Lễ tân thực hiện Check-out và xóa mã PIN, tagCode phòng",
)
async def check_out_room(
    room_id: str,
    db: AsyncSession = Depends(get_db),
):
    """
    Thủ tục Check-out phòng:
    - Xóa tên khách, mã PIN, số CCCD và thẻ NFC tagCode để đảm bảo bảo mật.
    - Đổi trạng thái phòng thành 'CLEANING'.
    """
    room = await _get_room_by_id_or_number(db, room_id)
    if not room:
        raise HTTPException(status_code=404, detail="Không tìm thấy phòng")

    room.current_guest_name = None
    if hasattr(room, "current_guest_phone"):
        room.current_guest_phone = None
    room.identity_number = None
    room.pin_code = None
    room.tag_code = None
    room.status = "CLEANING"

    # Đánh dấu các hóa đơn gọi món & room service đã hoàn thành của phòng này sang 'Settled' (đã check-out)
    from sqlalchemy import update
    from app.models.room_service import RoomServiceOrder

    await db.execute(
        update(RoomServiceOrder)
        .where(
            RoomServiceOrder.room_number == room.room_number,
            RoomServiceOrder.status == "Completed",
        )
        .values(status="Settled")
    )

    await db.flush()
    room_number, room_version = room.room_number, room.updated_at
    await db.commit()
    ROOM_PIN_ATTEMPTS.pop(room_number, None)
    session_manager.revoke_room_sessions(room_number, room_version)
    await db.refresh(room)
    return room
