"""Specialized room-service / restaurant and cancel-service ticket handlers for voice AI."""

import logging
import random
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.operations.shared import create_department_notification
from app.models.support_request import SupportRequest
from app.services.ai.constants import voice_order_action

logger = logging.getLogger(__name__)


async def handle_room_service_or_restaurant_ticket(
    db: AsyncSession,
    rm: str,
    items: str,
    *,
    action: str = "room_service",
) -> str:
    """Create or merge an F&B / Room Service ticket from a voice request."""
    items_lower = (items or "").lower()
    non_orderable_kw = [
        "xem lại", "xem lai", "cho tôi xem", "cho toi xem", "cho xem",
        "kiểm tra", "kiem tra", "trạng thái", "trang thai", "tiến độ", "tien do",
        "xong chưa", "xong chua", "khi nào", "bao giờ", "tại sao", "tai sao",
        "vì sao", "vi sao", "lý do", "ly do", "món đồ đặc", "mon do dac", "món đồ đạc",
        "đã đặt", "da dat", "đã gọi", "da goi"
    ]
    if any(k in items_lower for k in non_orderable_kw):
        logger.warning(f"[AITicketService] Bỏ qua tạo/gộp món rác từ câu hỏi tra cứu: '{items}'")
        return ""
    from app.api.v1.endpoints.operations.room_service_helpers import execute_create_room_service_order
    from app.repositories.room_service_repository import RoomServiceRepository
    from app.schemas.operations import RoomServiceOrderCreate
    from app.services.ai.catalog_match import resolve_catalog_request

    match = await resolve_catalog_request(db, items)
    if match and not match.get("lines"):
        return ""
    route = voice_order_action(action, items, match)
    if not match and route == "food_order" and action != "restaurant":
        return ""
    order = RoomServiceOrderCreate(
        room_number=rm, items=(match or {}).get("lines") or [{"name": items, "qty": 1}],
        note=items, is_service_request=route == "amenity_order",
    )
    saved = await execute_create_room_service_order(order, db, RoomServiceRepository(db))
    return getattr(saved, "ticket_code", None) or saved.order_number


async def handle_cancel_service_ticket(db: AsyncSession, rm: str, items: str) -> str:
    """Cancel the latest active SupportRequest / RoomServiceOrder for the room or log cancellation."""
    # Xử lý HỦY YÊU CẦU: Tìm ticket đang chờ gần nhất của số phòng đó và cập nhật thành 'Cancelled'
    from sqlalchemy.future import select
    from sqlalchemy import desc
    if db:
        stmt = (
            select(SupportRequest)
            .where(
                SupportRequest.room_number == rm,
                SupportRequest.status.in_(["Pending", "Unassigned", "In Progress"]),
            )
            .order_by(desc(SupportRequest.created_at))
            .limit(1)
        )
        res = await db.execute(stmt)
        active_req = res.scalar_one_or_none()
        if active_req:
            active_req.status = "Cancelled"
            active_req.description = f"{active_req.description or ''}\n[Khách hủy yêu cầu qua Robot]"

            # Đồng bộ sang RoomServiceOrder nếu đây là đơn phòng/ẩm thực
            try:
                from sqlalchemy import or_
                from app.models import RoomServiceOrder
                clean_t_code = (active_req.ticket_code or "").replace("ORD-", "").replace("REQ-", "").strip()
                stmt_rs = select(RoomServiceOrder).where(
                    or_(
                        RoomServiceOrder.support_request_id == active_req.id,
                        RoomServiceOrder.id == active_req.id,
                        (RoomServiceOrder.order_number == clean_t_code) if clean_t_code else (RoomServiceOrder.id == active_req.id),
                    )
                )
                res_rs = await db.execute(stmt_rs)
                linked_rs = res_rs.scalars().first()
                if linked_rs:
                    linked_rs.status = "Cancelled"
                    linked_rs.note = f"{linked_rs.note or ''}\n[Khách hủy yêu cầu qua Robot]"
            except Exception as ex_sync:
                logger.warning(f"[AITicketService] Sync RoomServiceOrder cancel error: {ex_sync}")

            await create_department_notification(
                db=db,
                department="Reception",
                title=f"Robot AI: Khách Phòng {rm} đã HỦY yêu cầu #{active_req.ticket_code}",
                description=f"Yêu cầu '{active_req.title}' đã được hủy thành công theo lệnh của khách.",
                request_id=active_req.id,
                request_type="cancellation",
                type="Alert",
            )
            await db.commit()
            logger.info(f"[AITicketService] Cancelled ticket #{active_req.ticket_code} for Room {rm}")
            return f"CANCELLED-{active_req.ticket_code}"

    cancel_code = f"CAN-{random.randint(1000, 9999)}"
    if db:
        req = SupportRequest(
            ticket_code=cancel_code,
            source="HCRobot Concierge AI Chat",
            title=f"Yêu cầu Hủy dịch vụ từ Phòng {rm}: {items}",
            room_number=rm,
            description=items or "Khách yêu cầu hủy dịch vụ nhưng không tìm thấy ticket chờ nào",
            guest_name=f"Guest (Room {rm})",
            department_id="DEP-RECEPTION",
            service_type_id="ST-RECEPTION",
            status="Pending",
        )
        db.add(req)
        await create_department_notification(
            db=db,
            department="Reception",
            title=f"Robot AI: Yêu cầu Hủy dịch vụ mới #{cancel_code}",
            description=f"Phòng {rm}: {items}",
            request_id=req.id,
            request_type="reception",
            type="Alert",
        )
        await db.commit()
    return cancel_code
