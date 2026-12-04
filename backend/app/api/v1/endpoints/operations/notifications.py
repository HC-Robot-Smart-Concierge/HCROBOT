from typing import List, Optional
from fastapi import APIRouter, Depends, Header, HTTPException, status, WebSocket, WebSocketDisconnect, Query
from app.services.notification_manager import notification_manager
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.auth import get_current_user
from app.core.database import get_db
from app.core.security import decode_access_token
from app.schemas.operations import NotificationCreate, NotificationResponse
from app.repositories import NotificationRepository, get_notification_repository
from .shared import TAG_NOTIF, create_department_notification

router = APIRouter()


def _is_admin_jwt_payload(payload: dict) -> bool:
    username = str(payload.get("username") or "").strip().lower()
    role = str(payload.get("role") or "").strip().lower()
    dept = str(payload.get("department") or "").strip().lower()
    default_dash = str(payload.get("default_dashboard") or "").strip().lower()
    if username.startswith("robot") or "robot" in role or default_dash == "robot_display":
        return False
    return (
        username == "admin"
        or "admin" in role
        or dept in {"executive", "operations"}
        or default_dash == "admin_portal"
    )


def resolve_notification_viewer_key(
    authorization: Optional[str] = None,
    department: Optional[str] = None,
    viewer_id: Optional[str] = None,
) -> str:
    """
    Xác định khóa định danh độc lập của tài khoản đang xem/thao tác thông báo.
    Mỗi tài khoản Staff và Admin đều có trạng thái đã đọc / đã xóa riêng biệt.
    """
    viewer_clean = (viewer_id or "").strip()
    dep_clean = (department or "").strip().lower()
    is_admin_scope = dep_clean in {"", "all", "admin", "executive", "operations admin", "toàn bộ"}

    payload = None
    if authorization and authorization.lower().startswith("bearer "):
        token = authorization.split(" ", 1)[1].strip()
        if token:
            payload = decode_access_token(token)

    if payload and payload.get("sub"):
        if viewer_clean:
            return f"acc:{viewer_clean}"
        token_sub = str(payload["sub"]).strip()
        is_admin_token = _is_admin_jwt_payload(payload)
        if is_admin_scope and not is_admin_token:
            return "portal:admin"
        return f"acc:{token_sub}"

    if viewer_clean:
        return f"acc:{viewer_clean}"
    if is_admin_scope:
        return "portal:admin"
    return f"dept:{NotificationRepository.canonical_department_key(department)}"


# 13. NOTIFICATION CENTER (Phòng ban & Toàn hệ thống)
# =====================================================================

@router.get("/notifications", response_model=List[NotificationResponse], tags=TAG_NOTIF, dependencies=[Depends(get_current_user)])
async def get_notifications(
    department: Optional[str] = None,
    limit: int = 50,
    viewer_id: Optional[str] = Query(None),
    authorization: Optional[str] = Header(None),
    repo: NotificationRepository = Depends(get_notification_repository),
):
    """
    Lấy danh sách thông báo được phân tách theo phòng ban, với trạng thái đọc/ẩn độc lập theo từng tài khoản.
    - Nhân viên phòng ban nào sẽ nhận thông báo phòng ban đó + thông báo chung 'All'.
    - Quản trị viên/Executive nhận toàn bộ thông báo.
    """
    viewer_key = resolve_notification_viewer_key(authorization, department, viewer_id)
    return await repo.list_notifications(department=department, limit=limit, viewer_key=viewer_key)


@router.post("/notifications", response_model=NotificationResponse, status_code=status.HTTP_201_CREATED, tags=TAG_NOTIF, dependencies=[Depends(get_current_user)])
async def create_notification_endpoint(
    notif_in: NotificationCreate,
    db: AsyncSession = Depends(get_db),
):
    """Tạo thông báo mới cho phòng ban."""
    notif = await create_department_notification(
        db=db,
        department=notif_in.department,
        title=notif_in.title,
        description=notif_in.description,
        request_id=notif_in.request_id,
        request_type=notif_in.request_type,
        type=notif_in.type,
    )
    await db.commit()
    await db.refresh(notif)
    return notif


@router.patch("/notifications/{notification_id}/read", response_model=NotificationResponse, tags=TAG_NOTIF, dependencies=[Depends(get_current_user)])
async def toggle_notification_read(
    notification_id: str,
    department: Optional[str] = Query(None),
    viewer_id: Optional[str] = Query(None),
    authorization: Optional[str] = Header(None),
    repo: NotificationRepository = Depends(get_notification_repository),
):
    """Đánh dấu thông báo đã đọc hoặc chưa đọc cho riêng tài khoản hiện tại."""
    viewer_key = resolve_notification_viewer_key(authorization, department, viewer_id)
    notif = await repo.toggle_read(notification_id, viewer_key=viewer_key)
    if not notif:
        raise HTTPException(status_code=404, detail="Không tìm thấy thông báo")
    return notif


@router.post("/notifications/mark-all-read", tags=TAG_NOTIF, dependencies=[Depends(get_current_user)])
async def mark_all_notifications_read(
    department: Optional[str] = None,
    viewer_id: Optional[str] = Query(None),
    authorization: Optional[str] = Header(None),
    repo: NotificationRepository = Depends(get_notification_repository),
):
    """Đánh dấu toàn bộ thông báo đang hiển thị là đã đọc cho riêng tài khoản hiện tại."""
    viewer_key = resolve_notification_viewer_key(authorization, department, viewer_id)
    await repo.mark_all_read(department=department, viewer_key=viewer_key)
    return {"message": "Đã đánh dấu tất cả thông báo là đã đọc", "department": department}


@router.delete("/notifications/{notification_id}", tags=TAG_NOTIF, dependencies=[Depends(get_current_user)])
async def delete_notification_item(
    notification_id: str,
    department: Optional[str] = Query(None),
    viewer_id: Optional[str] = Query(None),
    authorization: Optional[str] = Header(None),
    repo: NotificationRepository = Depends(get_notification_repository),
):
    """Ẩn/xóa thông báo khỏi hộp thư của riêng tài khoản hiện tại (không xóa của tài khoản khác)."""
    viewer_key = resolve_notification_viewer_key(authorization, department, viewer_id)
    dismissed = await repo.dismiss_notification(notification_id, viewer_key=viewer_key)
    if not dismissed:
        raise HTTPException(status_code=404, detail="Không tìm thấy thông báo")

    return {"message": "Đã xóa thông báo thành công", "id": notification_id}


# =====================================================================
# REALTIME NOTIFICATION WEBSOCKET HUB
# =====================================================================

@router.websocket("/ws/notifications")
async def notification_websocket_endpoint(
    websocket: WebSocket,
    department: Optional[str] = Query("All"),
):
    """
    Kênh WebSocket kết nối Real-time cho Trung tâm Thông báo Phòng ban & Điều phối Nghiệp vụ.
    Param: ?department=Housekeeping / F%26B / Bell%20Services / Maintenance / Reception / All
    """
    dept_val = (department or "All").strip() or "All"
    await notification_manager.connect(websocket, department=dept_val)
    try:
        while True:
            # Lắng nghe keep-alive ping từ client hoặc yêu cầu đổi phòng ban
            msg = await websocket.receive_text()
            if msg == "ping":
                await websocket.send_text("pong")
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        notification_manager.disconnect(websocket, department=dept_val)
