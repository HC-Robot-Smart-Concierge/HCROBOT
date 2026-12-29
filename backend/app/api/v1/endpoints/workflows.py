import asyncio
import logging
import uuid
from typing import List, Optional
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Path, Query, status

from app.api.v1.endpoints.auth import get_current_user, require_admin
from app.models.workflow import RobotWorkflow
from app.names import normalized_name
from app.repositories import MapRepository, WorkflowRepository, get_workflow_repository
from app.repositories.workflow_repository import GUEST_SCENARIO_TRIGGER
from app.schemas.workflow import (
    WorkflowResponse,
    WorkflowCreate,
    WorkflowUpdate,
    WorkflowExecuteRequest,
    WorkflowExecuteResponse,
    WorkflowSchedulePreviewRequest,
    WorkflowExecutionConfig,
    WorkflowBatterySimulation,
    WorkflowBatterySpeechReport,
    WorkflowGuestReport,
    WorkflowScreenReport,
    WorkflowScreenScheduleReport,
    WorkflowRouteBindingRequest,
    GuestScenarioCopy,
)
from app.services.workflow_schedule import weekly_schedule_ranges

logger = logging.getLogger(__name__)
router = APIRouter()

from app.api.v1.endpoints.default_workflows import CORE_WORKFLOWS, upgrade_legacy_move_step, upgrade_guest_service_steps

_workflows_seeded = False
DEFAULT_WORKFLOWS_BY_ID = {workflow["id"]: workflow for workflow in CORE_WORKFLOWS}


async def require_available_workflow_name(
    name: str, workflow_id: str, existing: RobotWorkflow | None, repo: WorkflowRepository,
) -> None:
    if existing and normalized_name(existing.name) == normalized_name(name):
        return
    if await repo.workflow_name_exists(name, workflow_id):
        raise HTTPException(status_code=409, detail=f"Tên workflow '{name.strip()}' đã tồn tại. Hãy chọn tên khác.")


async def require_workflow_idle(workflow_id, repo):
    from app.services.workflow_runtime import workflow_runtime

    if (await repo.list_active_run_ids(workflow_id)
            or any(report.workflow_id == workflow_id
                   for report in workflow_runtime.active_screen_reports().values())):
        raise HTTPException(status_code=409, detail="Hãy dừng workflow và chờ lượt chạy kết thúc trước khi chỉnh sửa.")


async def require_routes_idle(repo):
    if await repo.has_active_robot_run():
        raise HTTPException(status_code=409, detail="Dừng workflow trên xe và chờ lượt chạy kết thúc trước khi chỉnh tuyến.")


async def require_schedule_available(workflow_id, trigger, config, is_active, repo):
    if not is_active or trigger != "SCHEDULE" or config.execution_mode != "ROBOT" or config.route:
        return

    requested = [span for schedule in config.schedules for span in weekly_schedule_ranges(schedule)]
    await repo.lock_robot_schedule(config.robot_id)
    for other in await repo.list_workflows():
        if other.id == workflow_id or not other.is_active or other.trigger_type != "SCHEDULE":
            continue
        saved_config = other.execution_config or {}
        if (saved_config.get("execution_mode") != "ROBOT" or saved_config.get("route")
                or saved_config.get("robot_id", "RC-001") != config.robot_id):
            continue
        other_config = WorkflowExecutionConfig.model_validate(saved_config)
        for schedule in other_config.schedules:
            for start, end in weekly_schedule_ranges(schedule):
                if any(start < requested_end and requested_start < end
                       for requested_start, requested_end in requested):
                    raise HTTPException(status_code=409, detail=f'Khung giờ trùng với lịch của workflow “{other.name}”.')


def workflow_response(workflow):
    response = WorkflowResponse.model_validate(workflow)
    default = DEFAULT_WORKFLOWS_BY_ID.get(response.id)
    if default:
        if response.name == default["name"]:
            response.name_en = default.get("name_en")
        if response.description == default["description"]:
            response.description_en = default.get("description_en")
    return response


async def validate_route_geometry(route, repo):
    from app.services.hardware.ros2_runtime_service import Ros2RuntimeError, ros2_runtime_service
    from app.services.physical_map_storage import MapStorageError, resolve_map_yaml
    from app.services.physical_route_geometry import lock_route_geometry, route_keepout_overlap, validate_route_wall_clearance

    try:
        map_id = ros2_runtime_service.normalize_map_name(route.map_id)
        yaml_path = await resolve_map_yaml(
            map_id, repo.db, ros2_runtime_service.maps_dir, ros2_runtime_service.runtime_dir
        )
        await asyncio.to_thread(validate_route_wall_clearance, route.points, yaml_path)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except (OSError, KeyError, TypeError, Ros2RuntimeError, MapStorageError) as exc:
        raise HTTPException(status_code=422, detail='Chưa đọc được bản đồ đã lưu để kiểm tra điểm tuyến.') from exc

    await lock_route_geometry(repo.db, map_id)
    for zone in await MapRepository(repo.db).list_zones(map_id):
        overlap = route_keepout_overlap(route.points, zone)
        if overlap:
            raise HTTPException(status_code=422, detail=f'Không thể lưu tuyến: {overlap} chạm vùng cấm “{zone.name}”.')


async def validated_route_steps(steps, repo, *, route_cache=None):
    from app.services.workflow_routes import resolve_route_steps
    try:
        return await resolve_route_steps(steps, repo, route_cache=route_cache)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


async def validate_physical_settings(steps, config, repo, *, map_id=None, route_cache=None):
    if config.execution_mode != 'ROBOT':
        return
    from types import SimpleNamespace
    from app.services.workflow_plan import physical_plan
    try:
        await physical_plan(SimpleNamespace(is_active=True, steps=steps, execution_config=config.model_dump()),
                            repo, for_save=True, map_id=map_id, route_cache=route_cache)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


async def validate_saved_steps(steps, config, is_active, repo):
    from app.services.workflow_routes import configured_route_maps, has_map_bindings, resolve_route_steps, route_binding, unconfigured_route_steps
    if config.ui_start_disconnected:
        if is_active:
            raise HTTPException(status_code=422, detail="Nối node Bắt đầu với một bước trước khi bật workflow.")
        return
    if config.execution_mode != "ROBOT":
        return
    route_cache = {}
    if has_map_bindings(steps):
        route_steps = [step for step in steps if step.get("type") == "FOLLOW_ROUTE"]
        for map_id in sorted(await configured_route_maps(steps, repo, route_cache=route_cache)):
            try:
                await resolve_route_steps(steps, repo, map_id=map_id, allow_pending=True, route_cache=route_cache)
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
            bindings = [await route_binding(step.get("params") or {}, map_id, repo, route_cache=route_cache)
                        for step in route_steps]
            if all(binding.get("route_id") for binding in bindings):
                await validate_physical_settings(steps, config, repo, map_id=map_id, route_cache=route_cache)
        return
    pending = unconfigured_route_steps(steps)
    # The workflow can be enabled while its route parameters are being assigned.
    # Dispatch still requires every vehicle step to resolve into a runnable plan.
    await validated_route_steps([s for s in steps if s not in pending], repo, route_cache=route_cache)
    if not pending and (steps or is_active):
        await validate_physical_settings(steps, config, repo, route_cache=route_cache)


@router.post("/schedule-preview", summary="Xem lịch dự kiến, không phát lệnh robot", dependencies=[Depends(require_admin)])
async def preview_workflow_schedule(payload: WorkflowSchedulePreviewRequest):
    from app.services.workflow_schedule import preview_schedule
    return {"occurrences": preview_schedule(payload.execution_config),
            "dispatch_enabled": payload.execution_config.execution_mode == 'ROBOT'}


async def ensure_default_workflow(repo: WorkflowRepository):
    """Upgrade legacy steps once without re-seeding stock demo templates."""
    global _workflows_seeded
    if _workflows_seeded:
        return

    upgraded = await repo.upgrade_steps(upgrade_legacy_move_step, upgrade_guest_service_steps)
    if upgraded:
        logger.info("Updated legacy lobby workflow steps in: %s", ", ".join(upgraded))
    _workflows_seeded = True


@router.get("", response_model=List[WorkflowResponse], summary="Lấy danh sách các Step Workflows của Robot")
async def get_all_workflows(repo: WorkflowRepository = Depends(get_workflow_repository)):
    await ensure_default_workflow(repo)
    return [workflow_response(workflow) for workflow in await repo.list_workflows()]


@router.get("/guest-scenarios", response_model=dict[str, GuestScenarioCopy])
async def list_guest_scenario_copies(repo: WorkflowRepository = Depends(get_workflow_repository)):
    return await repo.list_guest_scenario_copies()


@router.put("/guest-scenarios/{scenario_id}", response_model=GuestScenarioCopy, dependencies=[Depends(require_admin)])
async def save_guest_scenario_copy(
    payload: GuestScenarioCopy,
    scenario_id: str = Path(max_length=50, pattern=r"^guest-demo-[a-z0-9_-]+$"),
    repo: WorkflowRepository = Depends(get_workflow_repository),
):
    if any(len(name) > 150 for name in (payload.name.vi, payload.name.en)):
        raise HTTPException(status_code=422, detail="Scenario names must be at most 150 characters.")
    if not await repo.save_guest_scenario_copy(scenario_id, payload.model_dump()):
        raise HTTPException(status_code=409, detail="This identifier belongs to another workflow.")
    return payload


@router.get("/{workflow_id}", response_model=WorkflowResponse, summary="Lấy chi tiết kịch bản Workflow")
async def get_workflow_by_id(
    workflow_id: str,
    repo: WorkflowRepository = Depends(get_workflow_repository),
):
    wf = await repo.get_by_id(workflow_id)
    if not wf:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy Workflow")
    return workflow_response(wf)


@router.post("", response_model=WorkflowResponse, summary="Tạo mới hoặc cập nhật kịch bản Workflow", dependencies=[Depends(require_admin)])
async def create_or_save_workflow(
    payload: WorkflowCreate,
    repo: WorkflowRepository = Depends(get_workflow_repository),
):
    wf_id = payload.id or f"wf-{uuid.uuid4().hex[:8]}"
    if wf_id.startswith("guest-demo-") or payload.trigger_type == GUEST_SCENARIO_TRIGGER:
        raise HTTPException(status_code=422, detail="Guest scenario IDs are reserved for the simulator.")
    existing = await repo.get_for_update(wf_id)
    if existing:
        await require_workflow_idle(wf_id, repo)
    if payload.execution_config.route or (existing and (existing.execution_config or {}).get('route')):
        await require_routes_idle(repo)

    # Convert steps models to plain dicts for JSON column
    steps_data = [s.model_dump() if hasattr(s, "model_dump") else s for s in payload.steps]
    await validate_saved_steps(steps_data, payload.execution_config, payload.is_active, repo)
    if payload.execution_config.route:
        await validate_route_geometry(payload.execution_config.route, repo)
    await require_schedule_available(wf_id, payload.trigger_type, payload.execution_config, payload.is_active, repo)
    await require_available_workflow_name(payload.name, wf_id, existing, repo)

    if existing:
        existing.name = payload.name
        existing.description = payload.description
        existing.trigger_type = payload.trigger_type
        existing.is_active = payload.is_active
        existing.steps = steps_data
        existing.execution_config = payload.execution_config.model_dump()
        existing.updated_at = datetime.now(timezone.utc).replace(tzinfo=None)
        await repo.commit()
        await repo.refresh(existing)
        return existing
    else:
        new_wf = RobotWorkflow(
            id=wf_id,
            name=payload.name,
            description=payload.description,
            trigger_type=payload.trigger_type,
            is_active=payload.is_active,
            steps=steps_data,
            execution_config=payload.execution_config.model_dump(),
        )
        await repo.create(new_wf, autocommit=True)
        return new_wf


@router.put("/{workflow_id}", response_model=WorkflowResponse, summary="Cập nhật Workflow", dependencies=[Depends(require_admin)])
async def update_workflow(
    workflow_id: str,
    payload: WorkflowUpdate,
    repo: WorkflowRepository = Depends(get_workflow_repository),
):
    from app.services.workflow_routes import ROUTE_FIELDS
    existing = await repo.get_for_update(workflow_id)
    if not existing:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy Workflow")

    if payload.model_fields_set == {"is_active"} and payload.is_active is False:
        from app.services.workflow_runtime import workflow_runtime

        await workflow_runtime.stop_workflow(workflow_id, repo)
        existing.is_active = False
        existing.updated_at = datetime.now(timezone.utc).replace(tzinfo=None)
        await repo.commit()
        await repo.refresh(existing)
        return existing

    await require_workflow_idle(workflow_id, repo)
    if payload.trigger_type == GUEST_SCENARIO_TRIGGER:
        raise HTTPException(status_code=422, detail="Guest scenarios are edited in the simulator.")
    effective_trigger = payload.trigger_type if payload.trigger_type is not None else existing.trigger_type
    effective_config = payload.execution_config or WorkflowExecutionConfig.model_validate(existing.execution_config or {})
    if effective_config.route or (existing.execution_config or {}).get('route'):
        await require_routes_idle(repo)
    effective_active = payload.is_active if payload.is_active is not None else existing.is_active
    if effective_active and effective_trigger == "SCHEDULE" and not any(s.enabled for s in effective_config.schedules):
        raise HTTPException(status_code=422, detail="Workflow theo lịch cần ít nhất một lịch đang bật")
    steps = existing.steps or []
    if payload.steps is not None:
        saved_routes = {step["step_id"]: step.get("params") or {}
                        for step in steps if step.get("type") == "FOLLOW_ROUTE"}
        steps = [step.model_dump() for step in payload.steps]
        for step in steps:
            if step["type"] == "FOLLOW_ROUTE" and step["step_id"] in saved_routes:
                for field in ROUTE_FIELDS:
                    step["params"].pop(field, None)
                    if field in saved_routes[step["step_id"]]:
                        step["params"][field] = saved_routes[step["step_id"]][field]
    await validate_saved_steps(steps, effective_config, effective_active, repo)
    if payload.execution_config and effective_config.route:
        await validate_route_geometry(effective_config.route, repo)
    await require_schedule_available(workflow_id, effective_trigger, effective_config, effective_active, repo)

    if payload.name is not None:
        await require_available_workflow_name(payload.name, workflow_id, existing, repo)
        existing.name = payload.name
    if payload.description is not None:
        existing.description = payload.description
    if payload.trigger_type is not None:
        existing.trigger_type = payload.trigger_type
    if payload.is_active is not None:
        existing.is_active = payload.is_active
    if payload.execution_config is not None:
        existing.execution_config = payload.execution_config.model_dump()
    if payload.steps is not None:
        existing.steps = steps

    existing.updated_at = datetime.now(timezone.utc).replace(tzinfo=None)
    await repo.commit()
    await repo.refresh(existing)
    return existing


@router.put("/{workflow_id}/steps/{step_id}/route", response_model=WorkflowResponse,
            summary="Gán tuyến trên map cho một bước workflow", dependencies=[Depends(require_admin)])
async def bind_step_route(workflow_id: str, step_id: str, payload: WorkflowRouteBindingRequest,
                          repo: WorkflowRepository = Depends(get_workflow_repository)):
    from copy import deepcopy
    from app.schemas.workflow import WorkflowRoute
    from app.services.workflow_routes import ROUTE_FIELDS, route_binding
    # Lock the target workflow and update only this parameter, preserving other steps/settings.
    workflow = await repo.get_for_update(workflow_id)
    if not workflow or (workflow.execution_config or {}).get('route'):
        raise HTTPException(status_code=404, detail="Không tìm thấy workflow cần gán tuyến")
    await require_workflow_idle(workflow_id, repo)
    await require_routes_idle(repo)
    steps = deepcopy(workflow.steps or [])
    matches = [s for s in steps if s.get('step_id') == step_id]
    if len(matches) != 1 or matches[0].get('type') != 'FOLLOW_ROUTE':
        raise HTTPException(status_code=422, detail="Chọn đúng bước Đi theo tuyến của workflow")
    step = matches[0]
    params = step.setdefault("params", {})
    previous_binding = await route_binding(params, payload.map_id, repo)
    previous = previous_binding.get("route_id") or None
    if 'expected_route_id' in payload.model_fields_set and previous != (payload.expected_route_id or None):
        raise HTTPException(status_code=409, detail="Tuyến của bước đã được thay đổi. Tải lại workflow trước khi gán.")
    template = await repo.get_by_id(payload.route_id)
    if not template or not template.is_active or not (template.execution_config or {}).get('route'):
        raise HTTPException(status_code=422, detail="Tuyến không còn khả dụng")
    route = WorkflowRoute.model_validate(template.execution_config['route'])
    if route.map_id != payload.map_id:
        raise HTTPException(status_code=422, detail="Tuyến không thuộc map đang cấu hình")
    binding = {
        "route_id": template.id,
        "repeat_count": payload.repeat_count if payload.repeat_count is not None else previous_binding.get("repeat_count", 1),
        "repeat_forever": payload.repeat_forever if payload.repeat_forever is not None else previous_binding.get("repeat_forever", False),
    }
    if previous_binding is params:
        for field in ROUTE_FIELDS[:-1]:
            params.pop(field, None)
    params.setdefault("route_bindings", {})[route.map_id] = binding
    config = WorkflowExecutionConfig.model_validate(workflow.execution_config or {})
    await validate_saved_steps(steps, config, workflow.is_active, repo)
    workflow.steps = steps
    workflow.updated_at = datetime.now(timezone.utc).replace(tzinfo=None)
    await repo.commit()
    await repo.refresh(workflow)
    return workflow


@router.delete("/{workflow_id}", summary="Xóa Workflow", dependencies=[Depends(require_admin)])
async def delete_workflow(
    workflow_id: str,
    repo: WorkflowRepository = Depends(get_workflow_repository),
):
    existing = await repo.get_for_update(workflow_id)
    if not existing:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy Workflow")
    await require_workflow_idle(workflow_id, repo)
    if (existing.execution_config or {}).get('route'):
        await require_routes_idle(repo)

    for workflow in await repo.list_workflows():
        if workflow.id == workflow_id:
            continue
        for step in workflow.steps or []:
            if step.get("type") != "FOLLOW_ROUTE":
                continue
            params = step.get("params") or {}
            bindings = [params, *(params.get("route_bindings") or {}).values()]
            if any(binding.get("route_id") == workflow_id for binding in bindings):
                raise HTTPException(status_code=409, detail=f"Tuyến đang được workflow '{workflow.name}' sử dụng. Đổi tuyến trong Khu vực của robot trước khi xóa.")

    await repo.delete(existing, autocommit=True)
    return {"status": "SUCCESS", "message": f"Đã xóa thành công Workflow {workflow_id}"}


from app.services.notification_manager import notification_manager


@router.get("/runs/recent", summary="Lịch sử lượt chạy xe thật", dependencies=[Depends(require_admin)])
async def recent_workflow_runs(workflow_id: Optional[str] = None):
    from app.services.workflow_runtime import workflow_runtime
    return await workflow_runtime.list_runs(workflow_id)


@router.get("/runs/history", summary="Lịch sử lượt chạy xe thật và lịch màn hình có phân trang", dependencies=[Depends(require_admin)])
async def workflow_run_history(
    before: Optional[str] = Query(default=None, min_length=1, max_length=50),
    limit: int = Query(default=20, ge=1, le=50),
):
    from app.services.workflow_runtime import workflow_runtime
    page = await workflow_runtime.run_history(before, limit)
    if page is None:
        raise HTTPException(404, "Không tìm thấy lượt chạy dùng để phân trang.")
    return page


@router.get("/runs/current", summary="Workflow hiện tại trên xe và màn hình robot")
async def current_workflows(include_route: bool = False, robot_id: Optional[str] = None):
    from app.services.workflow_runtime import workflow_runtime
    return await workflow_runtime.current_workflows(include_route=include_route, robot_id=robot_id)


@router.get("/runs/{run_id}/escort-navigation", dependencies=[Depends(require_admin)])
async def get_escort_navigation(run_id: str):
    from app.services.workflow_runtime import workflow_runtime
    return await workflow_runtime.current_escort_navigation(run_id)


@router.post("/runs/screen-status", summary="Màn hình robot cập nhật bước workflow hiện tại")
async def report_screen_workflow(payload: WorkflowScreenReport, robot_id: Optional[str] = None):
    from app.services.workflow_runtime import workflow_runtime
    stop = workflow_runtime.report_screen(payload)
    response = {"status": "ok", "stop_requested": stop}
    if payload.source == 'kiosk' and robot_id and not stop:
        response["run_status"] = workflow_runtime.kiosk_run_status(robot_id)
    return response


@router.post("/runs/screen-schedule", summary="Ghi nhận lượt workflow màn hình chạy theo lịch")
async def report_screen_schedule(payload: WorkflowScreenScheduleReport):
    from app.services.workflow_runtime import workflow_runtime
    return {"accepted": await workflow_runtime.record_screen_schedule(payload)}


@router.post("/runs/guest", summary="Màn hình robot báo khách: dừng xe, giữ xe, hoặc cho xe đi tiếp")
async def report_run_guest(payload: WorkflowGuestReport):
    from app.services.workflow_runtime import workflow_runtime
    return workflow_runtime.report_guest(payload.robot_id, payload.state, payload.idle_ms,
                                         run_id=payload.run_id, hold_id=payload.hold_id,
                                         source=payload.source, step_id=payload.step_id)


@router.post("/runs/{run_id}/battery-speech-done", summary="Màn hình robot báo hoàn thành lời thoại pin yếu")
async def report_battery_speech_done(run_id: str, payload: WorkflowBatterySpeechReport,
                                     user=Depends(get_current_user)):
    if user.default_dashboard != "robot_display":
        raise HTTPException(403, "Chỉ màn hình robot được báo hoàn thành lời thoại.")
    from app.services.workflow_runtime import workflow_runtime
    return {"accepted": workflow_runtime.report_battery_speech_done(run_id, payload.presentation_id)}


async def battery_simulation_state():
    from app.services.workflow_battery import read_battery, simulation
    return {"simulated_percent": simulation.percent, "real_percent": await read_battery()}


@router.get("/runs/battery-simulation", summary="Pin thật (ước tính) và pin giả lập", dependencies=[Depends(require_admin)])
async def get_battery_simulation():
    return await battery_simulation_state()


@router.put("/runs/battery-simulation", summary="Giả lập % pin để thử nhánh pin yếu (null: tắt)", dependencies=[Depends(require_admin)])
async def put_battery_simulation(payload: WorkflowBatterySimulation):
    from app.services.workflow_runtime import workflow_runtime
    workflow_runtime.simulate_battery(payload.percent)
    from app.services.robot_battery_alerts import check_battery
    try:  # Alert Admin right away instead of at the next poll; the poll retries on failure.
        await check_battery()
    except Exception as exc:
        logger.warning("Battery alert check after simulation change failed: %s", exc)
    return await battery_simulation_state()


@router.post("/runs/{run_id}/cancel", summary="Dừng lượt chạy xe thật", dependencies=[Depends(require_admin)])
async def cancel_workflow_run(run_id: str):
    from app.services.workflow_runtime import workflow_runtime
    run = await workflow_runtime.cancel(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Không tìm thấy lượt chạy")
    return run


@router.post("/{workflow_id}/stop", summary="Dừng workflow trên xe và màn hình")
async def stop_workflow(workflow_id: str, repo: WorkflowRepository = Depends(get_workflow_repository)):
    from app.services.workflow_runtime import workflow_runtime

    await repo.get_for_update(workflow_id)
    await workflow_runtime.stop_workflow(workflow_id, repo)
    await repo.commit()
    return {"status": "ok"}


@router.post("/{workflow_id}/preflight", dependencies=[Depends(require_admin)])
async def workflow_preflight(workflow_id: str, payload: WorkflowExecuteRequest,
                             repo: WorkflowRepository = Depends(get_workflow_repository)):
    from app.services.workflow_runtime import workflow_runtime
    wf = await repo.get_by_id(workflow_id)
    if not wf:
        raise HTTPException(404, "Không tìm thấy Workflow")
    return await workflow_runtime.preflight(wf, repo, payload.robot_id, payload.map_id)


@router.post("/{workflow_id}/execute", response_model=WorkflowExecuteResponse, summary="Gửi workflow hoặc tạo lượt chạy xe thật", dependencies=[Depends(require_admin)])
async def execute_workflow(
    workflow_id: str,
    payload: WorkflowExecuteRequest = WorkflowExecuteRequest(),
    repo: WorkflowRepository = Depends(get_workflow_repository),
):
    wf = await repo.get_for_update(workflow_id)
    if not wf:
        raise HTTPException(status_code=404, detail="Không tìm thấy Workflow")
    if not wf.is_active:
        raise HTTPException(status_code=409, detail="Workflow đang tắt")
    config = WorkflowExecutionConfig.model_validate(wf.execution_config or {})
    target_robot_id = payload.robot_id or config.robot_id or "RC-001"
    if config.execution_mode == "ROBOT":
        if payload.speed_factor != 1.0:
            raise HTTPException(status_code=422, detail="Xe thật sử dụng vận tốc cấu hình trong Nav2 và vùng giảm tốc.")
        from app.services.workflow_runtime import workflow_runtime
        try:
            run = await workflow_runtime.enqueue(wf, repo, target_robot_id,
                                                 local_only=True, map_id=payload.map_id,
                                                 manual=True, resume_from=payload.resume_from,
                                                 review_revision=payload.review_revision)
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        if not run:
            raise HTTPException(status_code=409, detail="Không tạo được lượt chạy workflow.")
        return WorkflowExecuteResponse(status=run["status"], message="Đã tạo lượt chạy; chờ kiểm tra Nav2 và định vị.",
                                       workflow_id=wf.id, executed_steps=0, logs=[], run_id=run["id"])
    if payload.resume_from or payload.review_revision:
        raise HTTPException(409, "Chỉ khôi phục lượt chạy xe thật.")
    steps = await validated_route_steps(wf.steps or [], repo)
    if not steps:
        raise HTTPException(status_code=422, detail="Workflow chưa có bước")
    await notification_manager.broadcast_to_department(None, {
        "type": "WORKFLOW_DISPATCH", "robot_id": target_robot_id,
        "workflow": {"id": wf.id, "name": wf.name, "steps": steps},
    })
    try:
        from app.models.logging import ActorTypeEnum, LogCategoryEnum, LogLevelEnum
        from app.services.logger_service import log_event
        log_event(
            level=LogLevelEnum.INFO,
            category=LogCategoryEnum.ROBOT,
            event_type="WORKFLOW_RUN_STARTED",
            module="api.workflows",
            actor_type=ActorTypeEnum.ADMIN,
            actor_id="admin",
            robot_id=target_robot_id,
            message=f"[{target_robot_id}] Đã gửi workflow màn hình '{wf.name}' ({wf.id}) tới Màn hình Robot.",
            metadata={"workflow_id": wf.id, "workflow_name": wf.name, "mode": "SCREEN", "map_name": payload.map_id},
        )
    except Exception:
        pass
    # A broadcast is not a completion acknowledgment from the kiosk or vehicle.
    return WorkflowExecuteResponse(status="DISPATCHED", message="Đã gửi tới màn hình Robot; chưa xác nhận hoàn thành.",
                                   workflow_id=wf.id, executed_steps=0,
                                   logs=["Đã phát workflow tới màn hình; bước MOVE ở chế độ màn hình không điều khiển xe."])
