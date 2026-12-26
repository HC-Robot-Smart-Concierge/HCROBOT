"""Robot fleet, profile, job execution history, and maintenance schedule routes."""

from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import null
from sqlalchemy.exc import IntegrityError

from app.api.v1.endpoints.auth import get_current_user, require_admin
from app.interceptors import RouteInterceptor, audit_action
from app.models.logging import ActorTypeEnum, LogCategoryEnum, LogLevelEnum
from app.models.robot import Robot
from app.repositories import RobotRepository, get_robot_repository
from app.repositories.robot_repository import DEFAULT_ROBOT_ID
from app.services.logger_service import audit, log_event
from app.schemas.robot import (
    RobotJobCreate,
    RobotJobDetailResponse,
    RobotJobHistoryListResponse,
    RobotJobResponse,
    RobotMaintenanceListResponse,
    RobotMaintenanceScheduleCreate,
    RobotMaintenanceScheduleResponse,
    RobotMaintenanceScheduleUpdate,
    RobotProfileCreate,
    RobotProfileResponse,
    RobotProfileUpdate,
)
from .robot_hardware import router as hardware_router
from .pi_sync import router as pi_sync_router
from .robot_ssh import router as ssh_router
from .shared import TAG_OPS, create_department_notification
from app.services.hardware.pi5_ssh_service import normalize_mac

router = APIRouter(route_class=RouteInterceptor)
router.include_router(hardware_router)
router.include_router(pi_sync_router)
router.include_router(ssh_router)


def _get_live_hardware_status() -> Optional[str]:
    try:
        from app.services.hardware.rplidar_service import rplidar_service

        if rplidar_service.is_connected and rplidar_service.is_running:
            return "RPLIDAR_ACTIVE"
        if rplidar_service.is_connected:
            return "RPLIDAR_CONNECTED"
        return "HARDWARE_STANDBY"
    except Exception:
        return None


def _build_profile_payload(robot: Any, counts: Dict[str, int]) -> Dict[str, Any]:
    return {
        "id": robot.id,
        "code": robot.code,
        "name": robot.name,
        "model_type": robot.model_type,
        "serial_number": getattr(robot, "serial_number", None),
        "firmware_version": getattr(robot, "firmware_version", None),
        "status": robot.status,
        "battery_level": robot.battery_level,
        "current_location": robot.current_location,
        "is_online": robot.is_online,
        "ip_address": robot.ip_address,
        "mac_address": getattr(robot, "mac_address", None),
        "last_heartbeat": robot.last_heartbeat,
        "notes": getattr(robot, "notes", None),
        "created_at": robot.created_at,
        "updated_at": robot.updated_at,
        "total_jobs": counts.get("total_jobs", 0),
        "completed_jobs": counts.get("completed_jobs", 0),
        "upcoming_maintenance": counts.get("upcoming_maintenance", 0),
        "overdue_maintenance": counts.get("overdue_maintenance", 0),
        "hardware_status": _get_live_hardware_status() if robot.id == DEFAULT_ROBOT_ID else None,
    }


async def _get_or_ensure_robot(
    repo: RobotRepository,
    robot_id: str,
    *,
    ensure_aliases: Tuple[str, ...] = (DEFAULT_ROBOT_ID,),
):
    robot = await repo.get_by_id_or_code(robot_id)
    if not robot and robot_id in ensure_aliases:
        robot = await repo.ensure_default_robot()
    return robot


@router.get(
    "/fleet",
    response_model=List[Dict[str, Any]],
    tags=TAG_OPS,
    summary="Danh sách trạng thái đội Robot HCRobot",
    dependencies=[Depends(get_current_user)],
)
async def get_robot_fleet(repo: RobotRepository = Depends(get_robot_repository)):
    """Trả về hồ sơ và trạng thái của các robot đã đăng ký."""
    robots = await repo.list_robots()
    fleet: List[Dict[str, Any]] = []
    for r in robots:
        counts = await repo.get_summary_counts(r.id)
        fleet.append(
            {
                "id": r.id,
                "code": r.code,
                "name": r.name,
                "model_type": r.model_type,
                "status": r.status,
                "battery_level": r.battery_level,
                "battery": f"{r.battery_level}%",
                "current_location": r.current_location,
                "is_online": r.is_online,
                "ip_address": r.ip_address,
                "mac_address": getattr(r, "mac_address", None),
                "last_heartbeat": r.last_heartbeat.isoformat() if r.last_heartbeat else None,
                "total_jobs": counts["total_jobs"],
                "upcoming_maintenance": counts["upcoming_maintenance"],
                "overdue_maintenance": counts["overdue_maintenance"],
            }
        )
    return fleet


@router.post(
    "/robot/profile",
    response_model=RobotProfileResponse,
    status_code=status.HTTP_201_CREATED,
    tags=TAG_OPS,
    summary="Tạo hồ sơ robot",
)
async def create_robot_profile(
    payload: RobotProfileCreate,
    repo: RobotRepository = Depends(get_robot_repository),
    current_user=Depends(require_admin),
):
    code = payload.code.upper()
    duplicate = HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Mã robot '{code}' đã tồn tại.")
    if code in {DEFAULT_ROBOT_ID, "HC_PI5_01"} or await repo.get_by_id_or_code(code):
        raise duplicate

    clean_name = payload.name.strip()
    existing_name = await repo.get_by_name(clean_name)
    if existing_name:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Tên robot '{clean_name}' đã được sử dụng cho robot '{existing_name.code}'.",
        )

    clean_ip = (payload.ip_address or "").strip() or None
    if clean_ip:
        existing_ip = await repo.get_by_ip(clean_ip)
        if existing_ip:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Địa chỉ IP Pi 5 '{clean_ip}' đã được khai báo cho robot '{existing_ip.code}'.",
            )

    try:
        normalized_mac = normalize_mac(payload.mac_address) if payload.mac_address else None
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc

    if normalized_mac:
        existing_mac = await repo.get_by_mac(normalized_mac)
        if existing_mac:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Địa chỉ MAC '{normalized_mac}' đã được khai báo cho robot '{existing_mac.code}'.",
            )

    robot = Robot(
        id=code, code=code, name=clean_name, model_type=payload.model_type,
        ip_address=clean_ip, mac_address=normalized_mac,
        status="OFFLINE", is_online=False,
        battery_level=0, current_location="", serial_number=null(), firmware_version=null(),
    )
    try:
        await repo.create(robot, autocommit=True)
    except IntegrityError as exc:
        await repo.db.rollback()
        raise duplicate from exc

    actor_id = getattr(current_user, "username", None) or getattr(current_user, "id", "admin")
    actor_name = getattr(current_user, "full_name", None) or str(actor_id)
    after_state = {
        "code": robot.code,
        "name": robot.name,
        "model_type": robot.model_type,
        "ip_address": robot.ip_address,
        "mac_address": robot.mac_address,
    }
    audit(
        action="CREATE",
        resource_type="ROBOT_PROFILE",
        resource_id=robot.id,
        actor_type=ActorTypeEnum.ADMIN,
        actor_id=str(actor_id),
        actor_name=str(actor_name),
        after_state=after_state,
    )
    log_event(
        level=LogLevelEnum.INFO,
        category=LogCategoryEnum.ROBOT,
        event_type="ROBOT_PROFILE_CREATED",
        module="operations.robot_control",
        message=(
            f"Khai báo robot mới {robot.code} ({robot.name})"
            f" · IP: {robot.ip_address or 'chưa đặt'}"
            f" · MAC: {robot.mac_address or 'chưa đặt'}"
        ),
        actor_type=ActorTypeEnum.ADMIN,
        actor_id=str(actor_id),
        robot_id=robot.id,
        metadata=after_state,
    )
    return _build_profile_payload(robot, {})


@router.get(
    "/robot/profile",
    response_model=RobotProfileResponse,
    tags=TAG_OPS,
    summary="Lấy hồ sơ và trạng thái vận hành của robot",
    dependencies=[Depends(get_current_user)],
)
async def get_robot_profile(
    robot_id: str = Query(DEFAULT_ROBOT_ID, description="Mã hoặc ID robot (mặc định RC-001)"),
    repo: RobotRepository = Depends(get_robot_repository),
):
    robot = await _get_or_ensure_robot(repo, robot_id, ensure_aliases=(DEFAULT_ROBOT_ID, "hc_pi5_01"))
    if not robot:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Không tìm thấy hồ sơ robot '{robot_id}'")

    counts = await repo.get_summary_counts(robot.id)
    return _build_profile_payload(robot, counts)


@router.put(
    "/robot/profile",
    response_model=RobotProfileResponse,
    tags=TAG_OPS,
    summary="Cập nhật hồ sơ và trạng thái vận hành của robot",
)
async def update_robot_profile(
    payload: RobotProfileUpdate,
    robot_id: str = Query(DEFAULT_ROBOT_ID, description="Mã hoặc ID robot (mặc định RC-001)"),
    repo: RobotRepository = Depends(get_robot_repository),
    current_user=Depends(require_admin),
):
    robot = await _get_or_ensure_robot(repo, robot_id, ensure_aliases=(DEFAULT_ROBOT_ID, "hc_pi5_01"))
    if not robot:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Không tìm thấy hồ sơ robot '{robot_id}'")

    prev_status = (robot.status or "").upper()
    prev_battery = robot.battery_level if robot.battery_level is not None else 100
    prev_online = bool(robot.is_online)

    updates = payload.model_dump(exclude_unset=True)
    before_state: Dict[str, Any] = {}
    after_state: Dict[str, Any] = {}
    for field, val in updates.items():
        old_val = getattr(robot, field, None)
        if field == "status" and isinstance(val, str):
            new_val = val.strip().upper()
            setattr(robot, field, new_val)
        elif field == "name" and isinstance(val, str):
            new_val = val.strip()
            if new_val:
                existing_name = await repo.get_by_name(new_val)
                if existing_name and existing_name.id != robot.id:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail=f"Tên robot '{new_val}' đã được sử dụng cho robot '{existing_name.code}'.",
                    )
            setattr(robot, field, new_val)
        elif field == "ip_address":
            new_val = (val or "").strip() or None if isinstance(val, str) else val
            if new_val:
                existing_ip = await repo.get_by_ip(new_val)
                if existing_ip and existing_ip.id != robot.id:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail=f"Địa chỉ IP Pi 5 '{new_val}' đã được khai báo cho robot '{existing_ip.code}'.",
                    )
            setattr(robot, field, new_val)
        elif field == "mac_address":
            try:
                new_val = normalize_mac(val)
            except ValueError as exc:
                raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
            if new_val:
                existing_mac = await repo.get_by_mac(new_val)
                if existing_mac and existing_mac.id != robot.id:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail=f"Địa chỉ MAC '{new_val}' đã được khai báo cho robot '{existing_mac.code}'.",
                    )
            setattr(robot, field, new_val)
        else:
            new_val = val
            setattr(robot, field, new_val)
        if old_val != new_val:
            before_state[field] = old_val
            after_state[field] = new_val

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    robot.last_heartbeat = now
    robot.updated_at = now

    new_status = (robot.status or "").upper()
    new_battery = robot.battery_level if robot.battery_level is not None else 100
    if new_status == "ERROR" and prev_status != "ERROR":
        await create_department_notification(
            db=repo.db,
            department="Admin",
            title=f"[CẢNH BÁO ROBOT] {robot.code} báo lỗi phần cứng / vận hành",
            description=f"Robot {robot.name} ({robot.code}) tại {robot.current_location} chuyển sang trạng thái ERROR.",
            request_id=robot.id,
            request_type="robot_alert",
            type="UrgentAlert",
        )
    elif (new_status == "OFFLINE" and prev_status != "OFFLINE") or (prev_online and not bool(robot.is_online)):
        await create_department_notification(
            db=repo.db,
            department="Admin",
            title=f"[CẢNH BÁO KẾT NỐI] Robot {robot.code} mất kết nối",
            description=f"Robot {robot.name} ({robot.code}) đã ngắt kết nối tại {robot.current_location}.",
            request_id=robot.id,
            request_type="robot_alert",
            type="Warning",
        )
    if new_battery < 15 and prev_battery >= 15:
        await create_department_notification(
            db=repo.db,
            department="Admin",
            title=f"[PIN YẾU] Robot {robot.code} còn {new_battery}% pin",
            description=f"Dung lượng pin của {robot.code} giảm xuống {new_battery}% (< 15%) tại {robot.current_location}. Vui lòng kiểm tra lộ trình về trạm sạc.",
            request_id=robot.id,
            request_type="robot_alert",
            type="Warning",
        )

    await repo.commit()
    await repo.refresh(robot)

    if after_state:
        actor_id = getattr(current_user, "username", None) or getattr(current_user, "id", "admin")
        actor_name = getattr(current_user, "full_name", None) or str(actor_id)
        changed_summary = ", ".join(f"{k}: {before_state.get(k)} → {v}" for k, v in after_state.items())
        audit(
            action="UPDATE",
            resource_type="ROBOT_PROFILE",
            resource_id=robot.id,
            actor_type=ActorTypeEnum.ADMIN,
            actor_id=str(actor_id),
            actor_name=str(actor_name),
            before_state=before_state,
            after_state=after_state,
        )
        log_event(
            level=LogLevelEnum.INFO,
            category=LogCategoryEnum.ROBOT,
            event_type="ROBOT_PROFILE_UPDATED",
            module="operations.robot_control",
            message=f"Cập nhật hồ sơ robot {robot.code}: {changed_summary}",
            actor_type=ActorTypeEnum.ADMIN,
            actor_id=str(actor_id),
            robot_id=robot.id,
            metadata={"before": before_state, "after": after_state},
        )

    counts = await repo.get_summary_counts(robot.id)
    return _build_profile_payload(robot, counts)


@router.get(
    "/robot/jobs",
    response_model=RobotJobHistoryListResponse,
    tags=TAG_OPS,
    summary="Lịch sử thực thi Job của Robot RC-001",
    dependencies=[Depends(get_current_user)],
)
async def list_robot_jobs(
    robot_id: str = Query(DEFAULT_ROBOT_ID, description="Mã robot (mặc định RC-001)"),
    status_filter: Optional[str] = Query(None, alias="status", description="Lọc trạng thái Job (COMPLETED, RUNNING, FAILED...)"),
    trigger_type: Optional[str] = Query(None, description="Lọc nguồn kích hoạt (MANUAL, SCHEDULE, AUTO_DETECT, VOICE...)"),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    repo: RobotRepository = Depends(get_robot_repository),
):
    robot = await _get_or_ensure_robot(repo, robot_id)
    target_id = robot.id if robot else robot_id

    items, stats = await repo.list_jobs(
        robot_id=target_id,
        status=status_filter,
        trigger_type=trigger_type,
        limit=limit,
        offset=offset,
    )
    return RobotJobHistoryListResponse(
        robot_id=target_id,
        total=stats["total"],
        completed=stats["completed"],
        running=stats["running"],
        failed=stats["failed"],
        items=[RobotJobResponse.model_validate(item) for item in items],
    )


@router.post(
    "/robot/jobs",
    response_model=RobotJobDetailResponse,
    status_code=status.HTTP_201_CREATED,
    tags=TAG_OPS,
    summary="Ghi nhận một lượt chạy Job thực tế của Robot",
    dependencies=[Depends(require_admin)],
)
async def create_robot_job(
    payload: RobotJobCreate,
    repo: RobotRepository = Depends(get_robot_repository),
):
    job = await repo.create_job_record(
        robot_id=payload.robot_id,
        title=payload.title,
        workflow_id=payload.workflow_id,
        trigger_type=payload.trigger_type,
        status=payload.status,
        current_step_index=payload.current_step_index,
        total_steps=payload.total_steps,
        error_message=payload.error_message,
        steps=payload.steps,
        events=payload.events,
    )
    if str(payload.status or "").upper() == "FAILED":
        await create_department_notification(
            db=repo.db,
            department="Admin",
            title=f"[JOB THẤT BẠI] Robot {payload.robot_id}: {payload.title}",
            description=payload.error_message or "Lượt chạy Job của Robot không thành công, cần kiểm tra chi tiết.",
            request_id=job.id,
            request_type="robot_alert",
            type="Warning",
        )
        await repo.commit()
    return RobotJobDetailResponse.model_validate(job)


@router.get(
    "/robot/jobs/{job_id}",
    response_model=RobotJobDetailResponse,
    tags=TAG_OPS,
    summary="Chi tiết các bước và sự kiện của một Job Robot",
    dependencies=[Depends(get_current_user)],
)
async def get_robot_job_detail(
    job_id: str,
    repo: RobotRepository = Depends(get_robot_repository),
):
    job = await repo.get_job_detail(job_id)
    if not job:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Không tìm thấy Job '{job_id}'")
    return RobotJobDetailResponse.model_validate(job)


@router.get(
    "/robot/maintenance",
    response_model=RobotMaintenanceListResponse,
    tags=TAG_OPS,
    summary="Danh sách lịch bảo trì định kỳ của Robot RC-001",
    dependencies=[Depends(get_current_user)],
)
async def list_robot_maintenance(
    robot_id: str = Query(DEFAULT_ROBOT_ID, description="Mã robot (mặc định RC-001)"),
    status_filter: Optional[str] = Query(None, alias="status", description="Lọc theo trạng thái (Scheduled, In Progress, Completed, Overdue)"),
    component: Optional[str] = Query(None, description="Lọc theo bộ phận (lidar, battery, motors, camera, chassis, software, general)"),
    repo: RobotRepository = Depends(get_robot_repository),
):
    robot = await _get_or_ensure_robot(repo, robot_id)
    target_id = robot.id if robot else robot_id

    items, stats = await repo.list_maintenance_schedules(
        robot_id=target_id,
        status=status_filter,
        component=component,
    )
    return RobotMaintenanceListResponse(
        robot_id=target_id,
        total=stats["total"],
        scheduled=stats["scheduled"],
        in_progress=stats["in_progress"],
        completed=stats["completed"],
        overdue=stats["overdue"],
        items=[RobotMaintenanceScheduleResponse.model_validate(it) for it in items],
    )


@router.post(
    "/robot/maintenance",
    response_model=RobotMaintenanceScheduleResponse,
    status_code=status.HTTP_201_CREATED,
    tags=TAG_OPS,
    summary="Tạo mới lịch bảo trì cho Robot RC-001",
    dependencies=[Depends(require_admin)],
)
@audit_action(action="CREATE", resource_type="ROBOT_MAINTENANCE", default_actor_id="admin")
async def create_robot_maintenance(
    payload: RobotMaintenanceScheduleCreate,
    repo: RobotRepository = Depends(get_robot_repository),
):
    item = await repo.create_maintenance_schedule(
        robot_id=payload.robot_id,
        title=payload.title,
        maintenance_type=payload.maintenance_type,
        component=payload.component,
        priority=payload.priority,
        status=payload.status,
        scheduled_date=payload.scheduled_date,
        interval_days=payload.interval_days,
        assigned_technician=payload.assigned_technician,
        notes=payload.notes,
    )
    return RobotMaintenanceScheduleResponse.model_validate(item)


@router.put(
    "/robot/maintenance/{schedule_id}",
    response_model=RobotMaintenanceScheduleResponse,
    tags=TAG_OPS,
    summary="Cập nhật lịch bảo trì Robot",
    dependencies=[Depends(require_admin)],
)
@router.patch(
    "/robot/maintenance/{schedule_id}",
    response_model=RobotMaintenanceScheduleResponse,
    tags=TAG_OPS,
    include_in_schema=False,
    dependencies=[Depends(require_admin)],
)
@audit_action(action="UPDATE", resource_type="ROBOT_MAINTENANCE", default_actor_id="admin")
async def update_robot_maintenance(
    schedule_id: str,
    payload: RobotMaintenanceScheduleUpdate,
    repo: RobotRepository = Depends(get_robot_repository),
):
    item = await repo.get_maintenance_by_id(schedule_id, for_update=True)
    if not item:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Không tìm thấy lịch bảo trì '{schedule_id}'")

    updates = payload.model_dump(exclude_unset=True, exclude={"auto_schedule_next"})
    updated = await repo.update_maintenance_schedule(
        item,
        updates=updates,
        auto_schedule_next=payload.auto_schedule_next,
    )
    return RobotMaintenanceScheduleResponse.model_validate(updated)


@router.delete(
    "/robot/maintenance/{schedule_id}",
    tags=TAG_OPS,
    summary="Xóa lịch bảo trì Robot",
    dependencies=[Depends(require_admin)],
)
@audit_action(action="DELETE", resource_type="ROBOT_MAINTENANCE", default_actor_id="admin")
async def delete_robot_maintenance(
    schedule_id: str,
    repo: RobotRepository = Depends(get_robot_repository),
):
    item = await repo.get_maintenance_by_id(schedule_id, for_update=True)
    if not item:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Không tìm thấy lịch bảo trì '{schedule_id}'")

    await repo.delete(item, autocommit=True)
    return {"success": True, "id": schedule_id, "message": "Đã xóa lịch bảo trì robot"}
