"""Bellman requests shared by voice AI, room PIN verification and the robot menu.

Guests can ask the Bell team for luggage handling and help moving to another
room. Each request is stored in ``support_requests`` under DEP-BELL / ST-BELL,
tagged with the service in ``extra_data["bell_service"]``.
"""
import hashlib
import random
import re

from sqlalchemy import func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.hotel import Room
from app.models.support_request import SupportRequest
from app.services.guest_service_options import get_guest_service_options, match_guest_service_option
from app.services.ai.constants import SERVICE_KEYWORDS, contains_keyword
from app.services.maintenance_request_service import (
    TERMINAL_STATUSES,
    maintenance_room_filter,
    normalize_room,
    normalize_text,
)

BELL_DEPARTMENT_ID = "DEP-BELL"
BELL_SERVICE_TYPE_ID = "ST-BELL"
GENERIC_LABEL = {"vi": "Hỗ trợ hành lý", "en": "Luggage assistance"}


class RoomNotOccupiedError(ValueError):
    """Raised when an in-house Lost & Found report targets a room that is not OCCUPIED."""

    def __init__(self, room_number: str):
        self.room_number = str(room_number or "").strip()
        self.code = "ROOM_NOT_OCCUPIED"
        super().__init__(f"Room {self.room_number} is not currently checked in.")

# Checked in order on accent-free text: specific wording ("lấy lại hành lý đã gửi")
# must win over generic luggage words that every service shares.
BELL_SERVICE_PATTERNS = {
    "lost_found": (r"\b(?:that lac|bi mat|mat do|mat hanh l[iy]|mat vali|mat tui|mat vi|mat dien thoai|quen do|quen hanh l[iy]|quen vali|de quen|bo quen|roi do|lam roi|tim do|tim hanh l[iy]|tim vali)\b"
                   r"|\b(?:lost|missing|forgot(?:ten)?|left behind|misplaced)\b.*\b(?:luggage|bag|bags|baggage|suitcase|item|items|property|wallet|phone|passport|belongings?)\b"
                   r"|\blost\s*(?:and|&)\s*found\b|\blost property\b"),
    "room_move": (r"\b(?:chuyen|doi) (?:do |hanh l[iy] |vali )?(?:sang |qua )?phong\b|\bphong moi\b"
                   r"|\broom (?:move|change)\b|\bchang(?:e|ing) rooms?\b"
                   r"|\bmov(?:e|ing) (?:to )?(?:a |an )?(?:new |another |different )room\b"),
    "luggage_retrieval": (r"\b(?:lay|nhan) lai (?:hanh l[iy]|vali|do|tui)\b|\bhanh l[iy] (?:da )?gui\b"
                   r"|\bretriev|\bstored (?:luggage|bags?|suitcases?)\b"),
    "luggage_storage": (r"\b(?:gui|giu|ky gui) (?:lai )?(?:hanh l[iy]|vali|do|tui)\b|\bgui giu\b"
                   r"|\bstor(?:e|age)\b|\b(?:keep|hold|leave) (?:my )?(?:luggage|bags?|suitcases?)\b"),
    "luggage_pickup": (r"\bxuong (?:sanh|tang tret|le tan|duoi)\b|\btra phong\b|\bcheck ?out\b|\bra (?:xe|taxi|cua)\b"
                   r"|\b(?:lay|mang|dem|chuyen|xach) (?:hanh l[iy]|vali|do|tui)(?: [a-z]+){0,3} xuong\b"
                   r"|\bpick(?:ing)? ?up\b|\bcollect\b|\b(?:down )?to the (?:lobby|car|taxi)\b|\bdown\b"),
    "luggage_delivery": (r"\blen phong\b|\b(?:mang|dem|dua|xach|chuyen|van chuyen) (?:hanh l[iy]|vali|do|tui)(?: [a-z]+){0,3} len\b"
                   r"|\b(?:up )?to my room\b|\bdeliver|\bbring\b|\bcarry\b"),
}


def classify_bell_request(text_value: str) -> str | None:
    """Return the Bellman service a guest asked for, or None for a generic luggage request."""
    value = normalize_text(text_value)
    return next((key for key, pattern in BELL_SERVICE_PATTERNS.items() if re.search(pattern, value)), None)


def bell_service_label(request: SupportRequest, english: bool = False) -> str:
    language = "en" if english else "vi"
    labels = (request.extra_data or {}).get("service_labels", {})
    return labels.get(language) or (request.title if not english else None) or GENERIC_LABEL[language]


def is_bell_inquiry(text_value: str) -> bool:
    """The guest is talking about luggage ("hành lý tôi đem lên chưa"), not food or housekeeping."""
    return contains_keyword(str(text_value or "").lower(), SERVICE_KEYWORDS["bellman"])


def _bell_query(clean_room: str):
    return select(SupportRequest).where(
        or_(SupportRequest.department_id == BELL_DEPARTMENT_ID, SupportRequest.service_type_id == BELL_SERVICE_TYPE_ID),
        maintenance_room_filter(clean_room),
    )


async def bell_status_reply(db: AsyncSession, room_number: str, english: bool = False) -> str:
    """Spoken answer to "has my luggage been brought up?": the newest open request, else the newest one."""
    clean_room = normalize_room(room_number)
    requests = (await db.execute(
        _bell_query(clean_room).order_by(SupportRequest.created_at.desc()).limit(20)
    )).scalars().all()
    if not requests:
        if english:
            return f"Room {room_number} has no luggage requests yet. Say \"luggage menu\" if you would like the Bell team's help."
        return f"Dạ phòng {room_number} hiện chưa có yêu cầu hành lý nào ạ. Quý khách nói \"menu hành lý\" nếu cần bộ phận Hành lý hỗ trợ nhé."

    def status_of(req):
        return (req.status or "Pending").strip().lower()

    open_requests = [r for r in requests if status_of(r) not in TERMINAL_STATUSES]
    target = open_requests[0] if open_requests else requests[0]
    status = status_of(target)
    label = bell_service_label(target, english)
    staff = target.assigned_staff_name
    if status in ("in progress", "assigned", "on the way"):
        phrase = (f"is being handled by {staff}" if staff else "is being handled by our Bell team") if english \
            else (f"đang được nhân viên {staff} xử lý" if staff else "đang được nhân viên Hành lý xử lý")
    elif status in ("completed", "resolved", "done", "delivered", "hoàn tất", "đã hoàn thành", "đã hoàn tất"):
        phrase = "has been completed" if english else "đã hoàn tất"
    elif status in TERMINAL_STATUSES:
        phrase = "was cancelled" if english else "đã bị hủy"
    else:
        phrase = "has been received and is waiting for a bellman" if english \
            else "đã được tiếp nhận và đang chờ nhân viên Hành lý nhận xử lý"
    others = len(open_requests) - 1 if target in open_requests else 0
    if english:
        more = f" You have {others} more open luggage request(s)." if others > 0 else ""
        return f"Your request \"{label}\" (#{target.ticket_code}) for Room {room_number} {phrase}.{more}"
    more = f" Phòng còn {others} yêu cầu hành lý khác đang chờ." if others > 0 else ""
    return f"Dạ yêu cầu \"{label}\" (#{target.ticket_code}) của Phòng {room_number} {phrase} ạ.{more}"


async def get_or_create_bell_request(
    db: AsyncSession,
    *,
    room_number: str | None,
    description: str,
    source: str,
    service_key: str | None = None,
    guest_name: str | None = None,
    room_id: str | None = None,
    notify_reception: bool = False,
    guest_status: str | None = None,
    contact_phone: str | None = None,
    contact_email: str | None = None,
    former_room: str | None = None,
) -> tuple[SupportRequest, bool]:
    """Return (ticket, created). Repeating an open request for the same room returns that ticket."""
    from app.api.v1.endpoints.operations.shared import create_department_notification

    room = str(room_number or "").strip()
    clean_room = normalize_room(room)
    options = {option.code: option for option in await get_guest_service_options(db, "bell")}
    if service_key not in options:
        match = match_guest_service_option(options.values(), description)
        service_key = match.code if match else classify_bell_request(description)
    option = options.get(service_key) if service_key else None
    if option is not None and not option.is_active:
        raise ValueError("This luggage service is currently unavailable")
    labels = {"vi": option.name_vi, "en": option.name_en} if option else GENERIC_LABEL

    is_lost_found = service_key == "lost_found"
    if not is_lost_found and not clean_room:
        raise ValueError("A room is required for a Bellman request")

    clean_phone = str(contact_phone or "").strip() or None
    clean_email = str(contact_email or "").strip() or None
    clean_former_room = normalize_room(former_room or "")
    normalized_guest_status: str | None = None
    display_location = room

    if is_lost_found:
        raw_status = str(guest_status or "").strip().lower()
        if raw_status in {"in_house", "checked_out", "visitor"}:
            normalized_guest_status = raw_status
        elif clean_former_room:
            normalized_guest_status = "checked_out"
        elif clean_room and not room.lower().startswith(("main lobby", "lobby", "former room")):
            normalized_guest_status = "in_house"
        else:
            normalized_guest_status = "visitor"

        if normalized_guest_status == "checked_out":
            if not clean_former_room and clean_room:
                clean_former_room = clean_room
            display_location = f"Former Room {clean_former_room}" if clean_former_room else "Main Lobby"
            clean_room = ""
        elif normalized_guest_status == "visitor":
            display_location = "Main Lobby"
            clean_room = ""
        else:
            if not clean_room:
                raise ValueError("A room is required for an in-house Lost & Found report")
            room_row = (
                await db.execute(
                    select(Room).where(func.lower(func.trim(Room.room_number)) == clean_room.lower()).limit(1)
                )
            ).scalar_one_or_none()
            if room_row is None or (room_row.status or "").strip().upper() != "OCCUPIED":
                raise RoomNotOccupiedError(clean_room)
            room_id = room_id or room_row.id
            if not guest_name and room_row.current_guest_name:
                guest_name = room_row.current_guest_name
            display_location = clean_room or room or "Main Lobby"

    # Serialize channels (voice, PIN, menu, double taps) for one room/contact until commit.
    lock_scope = clean_room or clean_former_room or (clean_phone or clean_email or display_location).lower()
    lock_key = int.from_bytes(hashlib.sha256(f"bell:{lock_scope}".encode()).digest()[:8], "big", signed=True)
    if db.bind is not None and db.bind.dialect.name == "postgresql":
        await db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": lock_key})

    if clean_room:
        room_match = maintenance_room_filter(clean_room)
        if room_id:
            room_match = or_(room_match, SupportRequest.room_id == room_id)
    else:
        room_match = SupportRequest.room_number == display_location
    open_requests = (await db.execute(
        select(SupportRequest).where(
            or_(SupportRequest.department_id == BELL_DEPARTMENT_ID, SupportRequest.service_type_id == BELL_SERVICE_TYPE_ID),
            room_match,
            func.lower(func.trim(func.coalesce(SupportRequest.status, "Pending"))).notin_(TERMINAL_STATUSES),
        ).order_by(SupportRequest.created_at, SupportRequest.id)
    )).scalars().all()
    for existing in open_requests:
        existing_key = (existing.extra_data or {}).get("bell_service")
        if is_lost_found:
            same_desc = normalize_text(existing.description or "") == normalize_text(description)
            same_contact = (
                (existing.guest_phone or (existing.extra_data or {}).get("contact_phone") or "") == (clean_phone or "")
                and ((existing.extra_data or {}).get("contact_email") or "") == (clean_email or "")
            )
            if (existing_key == "lost_found" or existing.request_type == "lost_found") and same_desc and same_contact:
                return existing, False
            continue
        if service_key and existing_key == service_key:
            return existing, False
        if not service_key and not existing_key and normalize_text(existing.description or "") == normalize_text(description):
            return existing, False

    label = labels["vi"]
    req_type = "lost_found" if is_lost_found else ("room_move" if service_key == "room_move" else "luggage")
    if is_lost_found:
        loc_tag = (
            f"Phòng {display_location}" if normalized_guest_status == "in_house" and clean_room
            else (f"Phòng cũ {clean_former_room}" if clean_former_room else "Sảnh chính")
        )
        ticket_title = (
            f"Báo cáo đồ thất lạc ({loc_tag}): {description}"
            if description and normalize_text(description) != normalize_text(label)
            else f"Báo cáo đồ thất lạc ({loc_tag})"
        )
    else:
        ticket_title = label

    extra_data: dict = {"bell_service": service_key, "service_labels": labels, "request_type": req_type}
    if is_lost_found:
        extra_data.update({
            "guest_status": normalized_guest_status,
            "contact_phone": clean_phone,
            "contact_email": clean_email,
            "former_room": clean_former_room or None,
            "handover_verification_required": True,
        })

    default_guest = (
        f"Guest ({display_location})" if is_lost_found and normalized_guest_status != "in_house"
        else f"Guest (Room {display_location})"
    )
    request = SupportRequest(
        ticket_code=f"BS-{random.randint(1000, 99999)}",
        title=ticket_title[:200],
        room_number=display_location,
        room_id=room_id if (not is_lost_found or normalized_guest_status == "in_house") else None,
        guest_name=(guest_name or "").strip() or default_guest,
        guest_phone=clean_phone,
        source=source,
        description=description or label,
        department_id=BELL_DEPARTMENT_ID,
        service_type_id=BELL_SERVICE_TYPE_ID,
        status="Pending",
        request_type=req_type,
        extra_data=extra_data,
    )
    db.add(request)
    await db.flush()

    # Reception sees room moves AND checked-out/visitor lost-and-found reports (to cross-check checkout history).
    should_notify_reception = (
        notify_reception
        or service_key == "room_move"
        or (is_lost_found and normalized_guest_status in {"checked_out", "visitor"})
    )
    departments = ("Bell Services", "Reception") if should_notify_reception else ("Bell Services",)
    notif_title = (
        f"Báo cáo Đồ thất lạc mới #{request.ticket_code}"
        if is_lost_found
        else f"Yêu cầu Hành lý mới #{request.ticket_code}: {label}"
    )
    contact_bits = [b for b in (request.guest_name, clean_phone, clean_email) if b]
    notif_desc = (
        f"{display_location} ({' · '.join(contact_bits)}): {request.description}"
        if is_lost_found and normalized_guest_status in {"checked_out", "visitor"}
        else f"Phòng {display_location}: {request.description}"
    )
    for department in departments:
        await create_department_notification(
            db,
            department=department,
            title=notif_title,
            description=notif_desc,
            request_id=request.id,
            request_type="bell_service",
            type="Request",
        )
    return request, True


def bell_request_message(request: SupportRequest, created: bool, english: bool = False) -> str:
    service_key = (request.extra_data or {}).get("bell_service")
    guest_status = (request.extra_data or {}).get("guest_status")
    label = bell_service_label(request, english)
    code, room = request.ticket_code, request.room_number
    if created:
        if service_key == "lost_found":
            if guest_status in {"checked_out", "visitor"}:
                if english:
                    return (
                        f"Your lost item report has been sent to our Bell Services & Front Desk teams (ticket #{code}). "
                        "Our staff will search right away and reach out using your contact details."
                    )
                return (
                    f"Dạ Rora đã tiếp nhận báo cáo đồ thất lạc của quý khách và chuyển tới bộ phận Hành lý và Lễ tân, mã phiếu #{code}. "
                    "Nhân viên sẽ kiểm tra tìm kiếm ngay và liên hệ qua thông tin quý khách đã cung cấp ạ."
                )
            if english:
                return f"Your lost item report for Room {room} has been sent to our Bell & Lost & Found team (ticket #{code}). Our staff will search right away and contact you shortly."
            return f"Dạ Rora đã tiếp nhận báo cáo đồ thất lạc của Phòng {room} và chuyển tới bộ phận Hành lý, mã phiếu #{code}. Nhân viên sẽ kiểm tra tìm kiếm và liên hệ quý khách ngay ạ."
        if english:
            note = " Front Desk will confirm your new room." if service_key == "room_move" else ""
            return f"Your request \"{label}\" for Room {room} has been sent to the Bell team (ticket #{code}).{note}"
        note = " Lễ tân sẽ xác nhận phòng mới với quý khách." if service_key == "room_move" else ""
        return f"Dạ Rora đã gửi yêu cầu \"{label}\" của Phòng {room} tới bộ phận Hành lý, mã phiếu #{code}.{note}"
    if service_key == "lost_found" and guest_status in {"checked_out", "visitor"}:
        if english:
            return f"An identical lost item report (#{code}) is already open. No new ticket was created."
        return f"Báo cáo đồ thất lạc tương tự (#{code}) đã được ghi nhận và đang xử lý. Hệ thống không tạo thêm phiếu mới."
    if english:
        return f"Room {room} already has an open request \"{label}\" (#{code}). No new ticket was created."
    return f"Phòng {room} đã có yêu cầu \"{label}\" đang chờ xử lý (#{code}). Hệ thống không tạo thêm phiếu mới."
