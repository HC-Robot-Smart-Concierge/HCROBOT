from typing import Dict, Optional, Set, Tuple
import uuid
from fastapi import APIRouter, Depends, HTTPException, WebSocket, WebSocketDisconnect, status, Header

from app.core.database import AsyncSessionLocal
from app.core.security import verify_password, hash_password, create_access_token, decode_access_token
from app.models.staff import Staff
from app.repositories import StaffRepository, get_staff_repository
from app.services.logger_service import audit, log_event, LogLevelEnum, LogCategoryEnum, ActorTypeEnum
from app.schemas.auth import (
    LoginRequest,
    TokenResponse,
    UserAuthProfile,
    ChangePasswordRequest,
    ProfileUpdateRequest,
    LogoutResponse,
)
from app.schemas.response import (
    UnauthorizedResponseSchema,
    ForbiddenResponseSchema,
    NotFoundResponseSchema,
)

router = APIRouter()

SESSION_REPLACED_CODE = "SESSION_REPLACED"
SESSION_REPLACED_DETAIL = "Tài khoản Robot đã được đăng nhập trên thiết bị khác."


class RobotSessionHub:
    """In-memory WebSocket registry to immediately kick superseded robot sessions."""

    def __init__(self) -> None:
        self._connections: Dict[str, Set[Tuple[str, WebSocket]]] = {}

    def register(self, user_id: str, sid: str, websocket: WebSocket) -> None:
        self._connections.setdefault(user_id, set()).add((sid, websocket))

    def connected(self, user_id: str, active_sid: Optional[str]) -> bool:
        return bool(active_sid) and any(sid == active_sid for sid, _ in self._connections.get(user_id, ()))

    def unregister(self, user_id: str, sid: str, websocket: WebSocket) -> None:
        bucket = self._connections.get(user_id)
        if not bucket:
            return
        bucket.discard((sid, websocket))
        if not bucket:
            self._connections.pop(user_id, None)

    async def kick_others(self, user_id: str, keep_sid: Optional[str]) -> int:
        bucket = list(self._connections.get(user_id, ()))
        kicked = 0
        for sid, ws in bucket:
            if keep_sid is not None and sid == keep_sid:
                continue
            self.unregister(user_id, sid, ws)
            kicked += 1
            try:
                await ws.send_json({
                    "type": "session_replaced",
                    "reason": SESSION_REPLACED_CODE,
                    "detail": SESSION_REPLACED_DETAIL,
                })
            except Exception:
                pass
            try:
                await ws.close(code=4401, reason=SESSION_REPLACED_CODE)
            except Exception:
                pass
        return kicked

    async def kick_sid(self, user_id: str, target_sid: str) -> int:
        bucket = list(self._connections.get(user_id, ()))
        kicked = 0
        for sid, ws in bucket:
            if sid != target_sid:
                continue
            self.unregister(user_id, sid, ws)
            kicked += 1
            try:
                await ws.send_json({
                    "type": "session_logged_out",
                    "reason": "LOGGED_OUT",
                })
            except Exception:
                pass
            try:
                await ws.close(code=4401, reason="LOGGED_OUT")
            except Exception:
                pass
        return kicked


robot_session_hub = RobotSessionHub()


def is_robot_account(staff: Staff) -> bool:
    """Returns True when the account belongs to a robot display (single active session enforced)."""
    return resolve_dashboard_for_staff(staff) == "robot_display"


def _validate_robot_session(staff: Staff, payload: dict) -> None:
    """Enforces single active session exclusively for robot accounts."""
    if not is_robot_account(staff):
        return
    active_sid = getattr(staff, "active_session_id", None)
    token_sid = payload.get("sid")
    if not token_sid or not active_sid or token_sid != active_sid:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=SESSION_REPLACED_DETAIL,
            headers={
                "WWW-Authenticate": "Bearer",
                "X-Auth-Error": SESSION_REPLACED_CODE,
            },
        )


USERNAME_ALIASES = {
    "room_service": "roomservice",
    "room-service": "roomservice",
    "room service": "roomservice",
    "f&b": "roomservice",
    "fb": "roomservice",
    "bellservices": "bellman",
    "bell_services": "bellman",
    "bell-services": "bellman",
    "bell services": "bellman",
    "bellservice": "bellman",
    "bell": "bellman",
    "receptionist": "reception",
    "frontdesk": "reception",
    "front_desk": "reception",
    "maintain": "maintenance",
    "kythuat": "maintenance",
    "ky_thuat": "maintenance",
    "administrator": "admin",
    "nhahang": "restaurant",
    "nha_hang": "restaurant",
    "nha hang": "restaurant",
    "datxe": "taxi",
    "dat_xe": "taxi",
    "dat xe": "taxi",
    "transport": "taxi",
    "transportation": "taxi",
    "livecall": "concierge",
    "live_call": "concierge",
    "troly": "concierge",
    "bep": "kitchen",
    "nha_bep": "kitchen",
    "nhabep": "kitchen",
    "chef": "kitchen",
}


def resolve_dashboard_for_staff(staff: Staff) -> str:
    """Ensures staff account is strictly mapped to their operational department dashboard."""
    role_lower = (staff.role or "").lower()
    username_lower = (staff.username or "").lower()
    if role_lower == "admin" or username_lower == "admin":
        return "admin_portal"
    if "robot" in role_lower or username_lower.startswith("robot"):
        return "robot_display"

    dept_lower = (staff.department or "").lower()
    if "housekeeping" in dept_lower or "buồng" in dept_lower or "housekeeping" in username_lower:
        return "room_service"
    if "reception" in dept_lower or "lễ tân" in dept_lower or "front" in dept_lower or "reception" in username_lower:
        return "reception"
    if "bell" in dept_lower or "hành lý" in dept_lower or "bell" in username_lower:
        return "bell_services"
    if "maint" in dept_lower or "kỹ thuật" in dept_lower or "maintenance" in username_lower:
        return "maintenance"
    if "kitchen" in dept_lower or "bếp" in dept_lower or "chef" in dept_lower or "kitchen" in username_lower:
        return "kitchen"
    if "concierge" in dept_lower or "trợ lý" in dept_lower or "taxi" in dept_lower or "concierge" in username_lower or "taxi" in username_lower:
        return "concierge"
    if "room" in dept_lower or "phục vụ" in dept_lower or "f&b" in dept_lower or "roomservice" in username_lower:
        return "room_service"

    if staff.default_dashboard and staff.default_dashboard != "room_service":
        return staff.default_dashboard

    return "reception"


@router.post(
    "/login",
    response_model=TokenResponse,
    summary="Đăng nhập hệ thống & cấp Access Token",
    responses={
        401: {"model": UnauthorizedResponseSchema, "description": "Tên đăng nhập hoặc mật khẩu không chính xác"},
        403: {"model": ForbiddenResponseSchema, "description": "Tài khoản đã bị vô hiệu hóa hoặc bị khóa"},
        409: {"description": "Cần xác nhận chuyển phiên robot đang kết nối"},
    },
)
async def login(
    login_in: LoginRequest,
    repo: StaffRepository = Depends(get_staff_repository),
):
    """Authenticates staff member with username & password, returns JWT token with assigned role & dashboard."""
    username_clean = login_in.username.strip().lower()
    username_clean = USERNAME_ALIASES.get(username_clean, username_clean)

    # 1. Query staff by username via repository
    staff = await repo.get_by_username(username_clean, load_department=True)

    # 2. Check credentials against DB
    if not staff or not verify_password(login_in.password, staff.password_hash):
        log_event(
            level=LogLevelEnum.WARNING,
            category=LogCategoryEnum.AUDIT,
            event_type="LOGIN_FAILED",
            module="app.api.v1.auth",
            message=f"Failed login attempt for username '{username_clean}'",
            actor_type=ActorTypeEnum.SYSTEM,
            actor_id=username_clean,
            metadata={"username": username_clean, "reason": "Invalid credentials"},
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Tên đăng nhập hoặc mật khẩu không chính xác.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    # 2.1 Check if staff account is active
    if staff.is_active is False or (staff.status and staff.status.lower() in ["inactive", "deleted"]):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Tài khoản này đã bị vô hiệu hóa (xóa mềm). Vui lòng liên hệ Quản trị viên.",
        )

    # Ask only after checking credentials, before touching the existing session.
    resolved_dashboard = resolve_dashboard_for_staff(staff)
    if (
        resolved_dashboard == "robot_display"
        and not login_in.replace_robot_session
        and robot_session_hub.connected(staff.id, staff.active_session_id)
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Màn hình robot khác đang dùng tài khoản này. Chuyển phiên sẽ đăng xuất màn hình đó.",
            headers={"X-Auth-Error": "ROBOT_SESSION_ACTIVE"},
        )

    # 3. Create JWT Token (with single active session enforcement for robot accounts)
    token_payload = {
        "sub": staff.id,
        "username": staff.username,
        "role": staff.role,
        "department": staff.department,
        "default_dashboard": resolved_dashboard,
    }
    login_state = {"role": staff.role, "department": staff.department}
    if resolved_dashboard == "robot_display":
        # Record handovers without storing session IDs or tokens in audit logs.
        login_state["previous_robot_session"] = bool(staff.active_session_id)
        login_state["switch_confirmed"] = login_in.replace_robot_session
        session_id = uuid.uuid4().hex
        staff.active_session_id = session_id
        await repo.commit()
        token_payload["sid"] = session_id
        login_state["replaced_connections"] = await robot_session_hub.kick_others(staff.id, keep_sid=session_id)

    token = create_access_token(data=token_payload)
    audit(
        action="LOGIN",
        resource_type="SESSION",
        resource_id=f"user_{staff.id}",
        actor_type=ActorTypeEnum.ADMIN if staff.role == "Admin" else ActorTypeEnum.STAFF,
        actor_id=staff.username,
        actor_name=staff.full_name,
        after_state=login_state,
    )

    user_profile = UserAuthProfile(
        id=staff.id,
        username=staff.username,
        code=staff.code,
        full_name=staff.full_name,
        role=staff.role,
        department=staff.department,
        default_dashboard=resolved_dashboard,
        location=staff.location,
        status=staff.status,
        avatar_url=staff.avatar_url,
        email=staff.email,
        phone=staff.phone,
    )

    return TokenResponse(
        access_token=token,
        token_type="bearer",
        user=user_profile,
        target_dashboard=resolved_dashboard,
    )


@router.get(
    "/me",
    response_model=UserAuthProfile,
    summary="Lấy thông tin tài khoản đang đăng nhập",
    responses={
        401: {"model": UnauthorizedResponseSchema, "description": "Thiếu hoặc Token JWT không hợp lệ/hết hạn"},
        404: {"model": NotFoundResponseSchema, "description": "Không tìm thấy thông tin nhân viên tương ứng"},
    },
)
async def get_current_user(
    authorization: str = Header(None),
    repo: StaffRepository = Depends(get_staff_repository),
):
    """Returns current user details decoded from Bearer JWT token."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or invalid Bearer token",
        )

    token = authorization.split(" ")[1]
    payload = decode_access_token(token)
    if not payload or "sub" not in payload:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired token",
        )

    user_id = payload["sub"]
    staff = await repo.get_by_id(user_id)
    if not staff:
        raise HTTPException(status_code=404, detail="User not found")
    if staff.is_active is False or (staff.status or "").lower() in {"inactive", "deleted"}:
        raise HTTPException(status_code=403, detail="Account is inactive")

    _validate_robot_session(staff, payload)

    user_profile = UserAuthProfile.model_validate(staff)
    user_profile.default_dashboard = resolve_dashboard_for_staff(staff)
    return user_profile


async def require_admin(user=Depends(get_current_user)):
    if user.default_dashboard != "admin_portal":
        raise HTTPException(status_code=403, detail="Administrator access required")
    return user


async def require_admin_fast(authorization: str = Header(None)):
    """Xác thực quyền Admin trực tiếp từ JWT đã ký trong RAM (0 truy vấn DB) cho luồng điều khiển real-time."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or invalid Bearer token",
        )

    token = authorization.split(" ", 1)[1].strip()
    payload = decode_access_token(token)
    if not payload or "sub" not in payload:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired token",
        )

    dashboard = payload.get("default_dashboard")
    role = str(payload.get("role") or "").strip().lower()
    if dashboard != "admin_portal" and role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Administrator access required",
        )
    return payload


@router.post(
    "/change-password",
    summary="Đổi mật khẩu tài khoản nhân viên",
    responses={
        400: {"description": "Mật khẩu hiện tại không chính xác"},
        401: {"model": UnauthorizedResponseSchema, "description": "Token JWT không hợp lệ"},
        404: {"model": NotFoundResponseSchema, "description": "Không tìm thấy tài khoản"},
    },
)
async def change_password(
    req: ChangePasswordRequest,
    user=Depends(get_current_user),
    repo: StaffRepository = Depends(get_staff_repository),
):
    """Changes authenticated staff user password and updates password_hash in database."""
    staff = await repo.get_by_id(user.id)
    if not staff:
        raise HTTPException(status_code=404, detail="Staff account not found")

    if not verify_password(req.current_password, staff.password_hash):
        raise HTTPException(status_code=400, detail="Mật khẩu hiện tại không chính xác")

    staff.password_hash = hash_password(req.new_password)
    await repo.commit()
    return {"message": "Mật khẩu đã được cập nhật thành công trong cơ sở dữ liệu!"}


@router.patch(
    "/profile",
    response_model=UserAuthProfile,
    summary="Cập nhật hồ sơ nhân viên",
    responses={
        401: {"model": UnauthorizedResponseSchema, "description": "Token JWT không hợp lệ"},
        404: {"model": NotFoundResponseSchema, "description": "Không tìm thấy tài khoản"},
    },
)
async def update_profile(
    req: ProfileUpdateRequest,
    user=Depends(get_current_user),
    repo: StaffRepository = Depends(get_staff_repository),
):
    """Updates administrator profile details in database (self-service profile editing is disabled for staff)."""
    staff = await repo.get_by_id(user.id)
    if not staff:
        raise HTTPException(status_code=404, detail="Staff account not found")
    is_admin_user = (
        (getattr(staff, "role", "") or "").lower() == "admin"
        or (getattr(staff, "username", "") or "").lower() == "admin"
    )
    if not is_admin_user:
        raise HTTPException(
            status_code=403,
            detail="Staff profile editing is disabled. Please contact an administrator.",
        )
    if (req.role is not None and req.role != staff.role) or (
        req.department is not None and req.department != staff.department
    ):
        raise HTTPException(status_code=403, detail="Role and department are managed by administrators")

    if req.full_name is not None:
        staff.full_name = req.full_name
    if req.code is not None:
        staff.code = req.code
    if req.avatar_url is not None:
        staff.avatar_url = req.avatar_url
    if req.status is not None:
        staff.status = req.status
    if req.location is not None:
        staff.location = req.location
    if req.email is not None:
        staff.email = req.email
    if req.phone is not None:
        staff.phone = req.phone

    await repo.commit()
    await repo.refresh(staff)
    profile = UserAuthProfile.model_validate(staff)
    profile.default_dashboard = resolve_dashboard_for_staff(staff)
    return profile


@router.post("/logout", response_model=LogoutResponse)
async def logout(
    authorization: Optional[str] = Header(None),
    repo: StaffRepository = Depends(get_staff_repository),
):
    """
    Logs out the current staff user.
    Records audit trail and session termination event in database.
    Always succeeds gracefully so the client can clear its local session cleanly.
    """
    if authorization and authorization.startswith("Bearer "):
        token = authorization.split(" ")[1]
        payload = decode_access_token(token)
        if payload and "sub" in payload:
            user_id = payload["sub"]
            staff = await repo.get_by_id(user_id)
            if staff:
                token_sid = payload.get("sid")
                if is_robot_account(staff) and token_sid and getattr(staff, "active_session_id", None) == token_sid:
                    staff.active_session_id = None
                    await repo.commit()
                    await robot_session_hub.kick_sid(staff.id, token_sid)

                # 1. Ghi log audit hệ thống
                audit(
                    action="LOGOUT",
                    resource_type="SESSION",
                    resource_id=f"user_{staff.id}",
                    actor_type=ActorTypeEnum.ADMIN if staff.role == "Admin" else ActorTypeEnum.STAFF,
                    actor_id=staff.username,
                    actor_name=staff.full_name,
                    after_state={"status": "logged_out"},
                )
                return LogoutResponse(
                    message=f"Đăng xuất tài khoản {staff.username} thành công.",
                    success=True,
                )

    return LogoutResponse(message="Đăng xuất phiên làm việc thành công.", success=True)


async def _load_staff_for_ws(user_id: str) -> Optional[Staff]:
    """Loads a staff record using a short-lived DB session so WebSockets never hold pool connections."""
    async with AsyncSessionLocal() as db:
        repo = StaffRepository(db)
        return await repo.get_by_id(user_id, load_department=True)


@router.websocket("/ws/session")
async def robot_session_ws(websocket: WebSocket):
    """
    Lightweight WebSocket for robot accounts to receive immediate kick notifications
    when another device signs in with the same robot account.
    """
    await websocket.accept()
    token = websocket.query_params.get("token")
    if not token:
        await websocket.send_json({"type": "session_invalid", "reason": "MISSING_TOKEN"})
        await websocket.close(code=4401, reason="MISSING_TOKEN")
        return

    payload = decode_access_token(token)
    if not payload or "sub" not in payload:
        await websocket.send_json({"type": "session_invalid", "reason": "INVALID_TOKEN"})
        await websocket.close(code=4401, reason="INVALID_TOKEN")
        return

    staff = await _load_staff_for_ws(payload["sub"])
    if not staff or staff.is_active is False or (staff.status or "").lower() in {"inactive", "deleted"}:
        await websocket.send_json({"type": "session_invalid", "reason": "ACCOUNT_INACTIVE"})
        await websocket.close(code=4401, reason="ACCOUNT_INACTIVE")
        return

    if not is_robot_account(staff):
        await websocket.send_json({"type": "session_active", "enforced": False})
        await websocket.close(code=1000)
        return

    token_sid = payload.get("sid")
    active_sid = getattr(staff, "active_session_id", None)
    if not token_sid or not active_sid or token_sid != active_sid:
        await websocket.send_json({
            "type": "session_replaced",
            "reason": SESSION_REPLACED_CODE,
            "detail": SESSION_REPLACED_DETAIL,
        })
        await websocket.close(code=4401, reason=SESSION_REPLACED_CODE)
        return

    robot_session_hub.register(staff.id, token_sid, websocket)
    try:
        await websocket.send_json({"type": "session_active", "enforced": True, "sid": token_sid})
        while True:
            msg = await websocket.receive_text()
            if msg == "ping":
                await websocket.send_text("pong")
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        robot_session_hub.unregister(staff.id, token_sid, websocket)
