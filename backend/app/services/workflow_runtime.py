"""Persistent scheduling and supervised ROS worker lifecycle. No browser owns motion."""
import asyncio
import json
import logging
import os
import re
from pathlib import Path
import subprocess
import time
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import and_, case, or_, select, update
from sqlalchemy.exc import IntegrityError
from app.models.workflow import RobotWorkflow
from app.models.workflow_run import ACTIVE_RUN_STATUSES, LOCAL_PENDING, SCREEN_RUN_PREFIX, WorkflowRun
from app.repositories.workflow_repository import WorkflowRepository
from app.schemas.workflow import WorkflowExecutionConfig, WorkflowScreenReport, WorkflowScreenScheduleReport
from app.services.workflow_battery import POLL_SECONDS, has_battery_branch, run_percent, simulation
from app.services.workflow_guest_hold import (
    apply_guest_report, begin_guest_hold, clear_guest_hold, guest_control_fields, guest_source_step_ids, new_guest_state, run_phase,
    status_payload,
)
from app.services.workflow_lanes import BATTERY_PRESENTATION_TYPES
from app.services.workflow_plan import physical_plan
from app.services.workflow_preflight import (
    advance_checkpoint, check, latest_checkpoint, live_undervoltage, map_revision, plan_revision, report, require_ready, robot_checks,
)
from app.services.workflow_routes import current_route_snapshot, has_map_bindings, unconfigured_route_steps
from app.services.workflow_schedule import ZONE_OFFSETS, screen_schedule_at

logger = logging.getLogger(__name__)
TERMINAL = {"COMPLETED", "FAILED", "CANCELLED", "SKIPPED"}
LOW_BATTERY_STOP = 'Dừng tuyến do pin yếu.'
SCHEDULE_END = 'Đã đến giờ kết thúc theo lịch.'
SCHEDULE_HANDOFF_SECONDS = 15
SCREEN_STATUS_TTL = 18
MAX_SCREEN_REPORTS = 128
LEASE_SECONDS = 10.0
CONTROL_INTERVAL_SECONDS = 1.0
# Stop before the database's stale-owner recovery can release the robot (widened for weak FPTU Wi-Fi).
DATABASE_AUTHORIZATION_SECONDS = float(os.getenv('HCROBOT_WORKFLOW_DB_AUTH_SEC', '50.0'))
STALE_HEARTBEAT_SECONDS = float(os.getenv('HCROBOT_WORKFLOW_STALE_HEARTBEAT_SEC', '60.0'))
STATUS_REFRESH_SECONDS = 10.0
STATUS_SEND_TIMEOUT_SECONDS = 2.0
# Every teammate's backend shares the Supabase database and used to race for PENDING
# runs. A backend without the robot's Nav2 stack won the race, started a ROS worker
# that could not drive the robot, and the run died when its 10 s lease ran out.
WORKER_CHECK_SECONDS = 5.0
IDLE_TICK_SECONDS = 5.0
ACTIVE_TICK_SECONDS = 2.0
SCHEDULE_CHECK_INTERVAL_SECONDS = 20.0
STALE_CHECK_INTERVAL_SECONDS = 15.0
# Nobody running Navigation claimed it: fail with a clear reason and free the robot.
# Generous because created_at comes from the creating machine's clock (~20 s skew seen).
PENDING_TIMEOUT_SECONDS = 60.0
NO_WORKER_ERROR = ('Chưa có bộ thực thi nhận được định vị mới và Nav2 trên đúng bản đồ của workflow. '
                   'Kiểm tra Navigation trên máy điều khiển robot rồi chạy lại.')
NO_LOCAL_WORKER_ERROR = ('Backend nhận lệnh chưa thấy Nav2 và định vị đúng map hoặc đã khởi động lại. '
                         'Mở Khu vực của robot trên máy điều khiển robot, kiểm tra định vị rồi chạy lại.')


def due_schedule(workflow, now):
    if not workflow.is_active or workflow.trigger_type != "SCHEDULE":
        return None
    config = WorkflowExecutionConfig.model_validate(workflow.execution_config or {})
    if config.execution_mode != "ROBOT" or config.route or unconfigured_route_steps(workflow.steps or []):
        return None
    for item in config.schedules:
        local = now.astimezone(timezone(timedelta(hours=ZONE_OFFSETS[item.timezone])))
        if item.enabled and local.weekday() in item.days and local.strftime("%H:%M") == item.time:
            slot = f"{workflow.id}:{now.astimezone(timezone.utc).strftime('%Y%m%dT%H%M')}"
            if not item.end_time:
                return slot, None
            hour, minute = map(int, item.end_time.split(':'))
            end = local.replace(hour=hour, minute=minute, second=0, microsecond=0)
            if end <= local:
                end += timedelta(days=1)
            return slot, end.timestamp()
    return None


def due_slot(workflow, now):
    schedule = due_schedule(workflow, now)
    return schedule[0] if schedule else None


def has_looping_route(steps):
    return any((step.get('params') or {}).get('route_forever') is True for step in steps)


def run_view(run):
    view = {key: getattr(run, key) for key in (
        "id", "workflow_id", "name", "robot_id", "status", "current_step_index",
        "completed_steps", "round_index", "total_steps", "error", "events",
        "created_at", "started_at", "completed_at",
    )}
    if view['status'] == LOCAL_PENDING or (
            view['status'] == 'RUNNING' and getattr(run, 'owner', None) == 'pi-kiosk' and not run.started_at):
        view['status'] = 'PENDING'
    view['execution_mode'] = 'SCREEN' if run.id.startswith(SCREEN_RUN_PREFIX) else 'ROBOT'
    battery_event = next((event for event in reversed(run.events or []) if event.get('type') == 'EVENT_TRIGGERED'), None)
    has_battery_reason = (run.error or '').startswith(LOW_BATTERY_STOP)
    view['stopped_for_low_battery'] = battery_event is not None or has_battery_reason
    if battery_event and not has_battery_reason:
        reason = battery_stop_reason(battery_event)
        view['error'] = f'{reason} {run.error}' if run.error else reason
    view['has_looping_route'] = has_looping_route((run.payload or {}).get('steps') or [])
    view['resumed_from'] = ((run.payload or {}).get('resume') or {}).get('run_id')
    return view


def battery_stop_reason(event):
    detail = event.get('message')
    return f'{LOW_BATTERY_STOP} {detail}' if detail else LOW_BATTERY_STOP


async def add_workflow_alert(db, run, title, severity, *, detail=None, request_type='workflow_run'):
    from app.api.v1.endpoints.operations.shared import create_department_notification
    extra = (detail if detail is not None else run.error) or ''
    desc = f'{run.name} · {run.robot_id} · {run.id}. {extra}'.strip()
    return await create_department_notification(
        db, department='Admin', title=f'{title} · {run.name}',
        description=desc,
        request_id=run.id, request_type=request_type, type=severity, send_realtime=False,
    )


def atomic_json(path, data):
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')
    # DrvFS readers in WSL can briefly hold a Windows handle without delete
    # sharing. Retain atomic replacement, retrying that short sharing conflict.
    for attempt in range(20):
        try:
            temporary.replace(path)
            return
        except PermissionError:
            if attempt == 19:
                raise
            time.sleep(.01)


class WorkflowRuntime:
    def __init__(self, sessions=None, root=None, record_logs=None):
        uses_default = sessions is None
        if sessions is None:
            from app.core.database import AsyncSessionLocal
            sessions = AsyncSessionLocal
        self.sessions = sessions
        self.record_logs = uses_default if record_logs is None else bool(record_logs)
        self.root = root or Path(__file__).resolve().parents[3]
        self.directory = self.root / 'output/runtime/workflow-runs'
        self.owner = uuid.uuid4().hex
        self.running = {}
        self.guest_escorts = {}
        self.screen_reports = {}
        self.screen_stops = {}
        self._worker_map = None
        self._worker_checked_at = float('-inf')
        self._last_schedule_check_at = float('-inf')
        self._last_stale_check_at = float('-inf')
        self._has_active_db_runs = False
        self._periodic_tick = False
        self.task = None
        self.control_task = None
        self.battery_task = None
        self.monitor_task = None

    def _emit_robot_log(self, *, event_type: str, robot_id: str, message: str, level: str = 'INFO', metadata=None):
        if not self.record_logs:
            return
        try:
            from app.models.logging import ActorTypeEnum, LogCategoryEnum
            from app.services.logger_service import log_event
            log_event(
                level=level,
                category=LogCategoryEnum.ROBOT,
                event_type=event_type,
                module='services.workflow_runtime',
                actor_type=ActorTypeEnum.SYSTEM,
                actor_id='workflow_runtime',
                robot_id=robot_id or 'RC-001',
                message=message,
                metadata=metadata or {},
            )
        except Exception:
            pass

    async def validated_plan(self, workflow, repo, robot_id=None, map_id=None):
        if not map_id and has_map_bindings(workflow.steps or []):
            map_id = await self.localized_map()
            if not map_id:
                raise ValueError("Chưa xác định được bản đồ đang định vị. Chạy từ Khu vực của robot sau khi định vị Nav2.")
        plan = await physical_plan(workflow, repo, map_id=map_id)
        from app.repositories.map_repository import MapRepository
        from app.services.physical_map_storage import MapStorageError, resolve_map_yaml
        from app.services.physical_route_geometry import validate_run_routes
        from app.services.zone_geometry import point_in_zone
        if not re.fullmatch(r"[\w-]{1,128}", plan['map_id']):
            raise ValueError("Tên bản đồ không hợp lệ.")
        zones = await MapRepository(repo.db).list_zones(plan['map_id'])
        try:
            map_yaml = await resolve_map_yaml(
                plan['map_id'], repo.db, self.root / 'robot' / 'maps', self.root / 'output' / 'runtime'
            )
        except MapStorageError as exc:
            raise ValueError(f'Chưa đọc được bản đồ “{plan["map_id"]}” để kiểm tra tuyến trước khi chạy.') from exc
        plan["map_revision"] = await asyncio.to_thread(map_revision, map_yaml, zones)
        await asyncio.to_thread(validate_run_routes, plan['steps'], plan['map_id'], self.root / 'robot' / 'maps', zones, map_yaml=map_yaml)
        for step in plan['steps']:
            if step['type'] != 'MOVE':
                continue
            for zone in zones:
                if zone.type in {'KEEP_OUT', 'NO_STOP'} and point_in_zone(
                    step['params']['target_x'], step['params']['target_y'], zone
                ):
                    raise ValueError(f"Điểm đến nằm trong vùng {zone.name} ({zone.type}).")
        configured_robot_id = plan['config'].get('robot_id') or 'RC-001'
        target_robot_id = robot_id or configured_robot_id
        if target_robot_id != configured_robot_id:
            raise ValueError(f"Robot được chọn ({target_robot_id}) không khớp cấu hình workflow ({configured_robot_id}).")
        return plan, target_robot_id

    def vehicle_checks(self, robot_id):
        from app.services.hardware.mqtt_bridge import mqtt_bridge
        from app.services.hardware.pi_sync import pi_sync
        checks = robot_checks(mqtt_bridge, robot_id, 'wsl')
        if pi_sync.profile and pi_sync.profile == robot_id:
            mission = mqtt_bridge.get_mission_status()
            sync = mission.get("map_sync") or {}
            ready = (mission.get("online") and sync.get("controller") == "wsl"
                     and not sync.get("switching") and mission.get("state") not in ("STARTING", "RUNNING"))
            checks.append(check("handoff", ready, "WSL đang giữ quyền lái" if ready else
                                "Chưa xác nhận quyền điều khiển WSL. Kiểm tra Đồng bộ Pi 5."))
        return checks

    async def live_checks(self, plan, robot_id, *, fresh=False):
        name = plan["map_id"]
        route = any((step.get("params") or {}).get("source_route_id") for step in plan["steps"])
        if route:
            localized = await asyncio.to_thread(self._probe_worker_map, True)
        else:
            localized = await asyncio.to_thread(self._probe_worker_map) if fresh else await self.localized_map()
        checks = self.vehicle_checks(robot_id)
        checks.extend([
            check("map", plan.get("map_revision"), f"Bản đồ {name}" if plan.get("map_revision")
                  else "Chưa tải được bản đồ và ảnh bản đồ trên máy điều khiển."),
            check("navigation", localized == name, "Nav2, định vị, bản đồ vật cản và cảm biến sẵn sàng"
                  if localized == name else f"Kiểm tra Nav2, định vị trên {name}, bản đồ vật cản, LiDAR và encoder."),
        ])
        return checks

    async def preflight(self, workflow, repo, robot_id=None, map_id=None):
        try:
            plan, target = await self.validated_plan(workflow, repo, robot_id, map_id)
        except ValueError as exc:
            return report([check("plan", False, str(exc))])
        checks = await self.live_checks(plan, target)
        busy = await repo.db.scalar(select(WorkflowRun.id).where(WorkflowRun.active_robot_id == target))
        checks.extend([
            check("plan", True, "Các bước, tuyến và vùng an toàn hợp lệ"),
            check("available", not busy, "Robot đang có lượt chạy khác." if busy else f"{target} đang trống"),
        ])
        cursor = await latest_checkpoint(repo.db, workflow.id, target, plan, self.directory)
        return {**report(checks, cursor), "review_revision": plan_revision(plan)}

    async def enqueue(self, workflow, repo, robot_id=None, slot=None, *,
                      run_id=None, local_only=False, map_id=None, schedule_end_at=None,
                      manual=False, resume_from=None, review_revision=None):
        plan, target_robot_id = await self.validated_plan(workflow, repo, robot_id, map_id)
        if review_revision is not None and review_revision != plan_revision(plan):
            raise ValueError("Nội dung chạy đã thay đổi sau khi kiểm tra. Hãy kiểm tra lại.")
        if schedule_end_at is not None:
            plan['schedule_end_at'] = schedule_end_at
        if manual or resume_from:
            require_ready(await self.live_checks(plan, target_robot_id, fresh=True))
            plan['manual'] = True
        async with self.sessions() as db:
            if resume_from:
                cursor = await latest_checkpoint(db, workflow.id, target_robot_id, plan, self.directory)
                if not cursor or cursor["run_id"] != resume_from:
                    raise ValueError("Mốc khôi phục đã hết hiệu lực. Kiểm tra lại workflow, bản đồ và lượt chạy mới nhất.")
                # One successor per interrupted run, including concurrent retries from another admin.
                run_id = 'RUN-' + uuid.uuid5(uuid.NAMESPACE_URL, 'hcrobot/resume/' + resume_from).hex
                plan['resume'] = cursor
                plan['checkpoint'] = {k: cursor[k] for k in ('index', 'round', 'interval', 'tracking', 'at')}
                if cursor["schedule_end_at"] is not None:
                    plan["schedule_end_at"] = cursor["schedule_end_at"]
                local_only = True
            if run_id and (existing := await db.get(WorkflowRun, run_id)) is not None:
                return run_view(existing)
            if slot and await db.scalar(select(WorkflowRun.id).where(WorkflowRun.schedule_slot == slot)):
                return None
            run = WorkflowRun(id=run_id or f"RUN-{uuid.uuid4().hex[:16]}", workflow_id=workflow.id,
                              name=workflow.name, robot_id=target_robot_id, active_robot_id=target_robot_id,
                              schedule_slot=slot, status=LOCAL_PENDING if local_only else 'PENDING',
                              owner=self.owner if local_only else None, payload=plan,
                              total_steps=len(plan['steps']), events=[])
            if resume_from:
                run.round_index = cursor['round']
                run.current_step_index = cursor['index']
                run.completed_steps = cursor['completed']
            db.add(run)
            try:
                await db.commit()
            except IntegrityError:
                await db.rollback()
                if run_id and (existing := await db.get(WorkflowRun, run_id)) is not None:
                    return run_view(existing)
                if not slot:
                    raise ValueError("Robot đang có lượt chạy khác. Dừng hoặc chờ lượt đó hoàn tất.")
                # A busy scheduled slot is skipped, never unexpectedly replayed later.
                if await db.scalar(select(WorkflowRun.id).where(WorkflowRun.schedule_slot == slot)):
                    return None
                run = WorkflowRun(id=f"RUN-{uuid.uuid4().hex[:16]}", workflow_id=workflow.id,
                                  name=workflow.name, robot_id=target_robot_id, schedule_slot=slot,
                                  status='SKIPPED', payload=plan, total_steps=len(plan['steps']),
                                  events=[], error='Robot đang bận tại giờ chạy.', completed_at=datetime.utcnow())
                db.add(run)
                from app.api.v1.endpoints.operations.shared import queue_notification_broadcast
                try:
                    alert = await add_workflow_alert(db, run, 'Bỏ qua lịch chạy workflow', 'Warning')
                    await db.commit()
                except IntegrityError:
                    await db.rollback()
                    return None
                queue_notification_broadcast(alert)
            else:
                self._emit_robot_log(
                    event_type='WORKFLOW_RUN_STARTED',
                    robot_id=run.robot_id,
                    message=f"[{run.robot_id}] Bắt đầu workflow '{workflow.name}' ({run.id}) trên bản đồ '{plan.get('map_id') or 'N/A'}'.",
                    metadata={
                        'run_id': run.id,
                        'workflow_id': workflow.id,
                        'workflow_name': workflow.name,
                        'map_name': plan.get('map_id'),
                        'status': run.status,
                    },
                )
            return run_view(run)

    async def get_run(self, run_id):
        async with self.sessions() as db:
            run = await db.get(WorkflowRun, run_id)
            return run_view(run) if run else None

    async def list_runs(self, workflow_id=None, limit=20):
        async with self.sessions() as db:
            query = select(WorkflowRun).where(~WorkflowRun.id.startswith(SCREEN_RUN_PREFIX))
            query = query.order_by(WorkflowRun.created_at.desc()).limit(limit)
            if workflow_id:
                query = query.where(WorkflowRun.workflow_id == workflow_id)
            return [run_view(r) for r in (await db.scalars(query)).all()]

    async def run_history(self, before, limit):
        async with self.sessions() as db:
            query = select(WorkflowRun).order_by(WorkflowRun.created_at.desc(), WorkflowRun.id.desc())
            if before:
                cursor = await db.get(WorkflowRun, before)
                if cursor is None:
                    return None
                query = query.where(or_(
                    WorkflowRun.created_at < cursor.created_at,
                    and_(WorkflowRun.created_at == cursor.created_at, WorkflowRun.id < cursor.id),
                ))
            runs = (await db.scalars(query.limit(limit + 1))).all()
            return {
                "runs": [run_view(run) for run in runs[:limit]],
                "next_before": runs[limit - 1].id if len(runs) > limit else None,
            }

    async def record_screen_schedule(self, report: WorkflowScreenScheduleReport) -> bool:
        clock = datetime.now(timezone.utc)
        now = clock.replace(tzinfo=None)
        owner = f'kiosk:{report.run_key}'
        async with self.sessions() as db:
            existing = select(WorkflowRun).where(WorkflowRun.schedule_slot == report.slot)
            run = await db.scalar(existing.with_for_update())
            if run:
                if not run.id.startswith(SCREEN_RUN_PREFIX) or run.owner != owner:
                    return False
                if run.status in TERMINAL:
                    return True
                if report.status == 'RUNNING':
                    run.heartbeat_at = now
                else:
                    deadline = run.payload.get('schedule_end_at')
                    if report.status == 'END_SCHEDULE' and (deadline is None or clock.timestamp() + 5 < deadline):
                        return False
                    run.status = 'CANCELLED' if report.status == 'END_SCHEDULE' else report.status
                    run.error = SCHEDULE_END if report.status == 'END_SCHEDULE' else None
                    run.completed_at = now
                await db.commit()
                return True
            if report.status != 'RUNNING':
                return False

            workflow_id, stamp = report.slot.rsplit(':', 1)
            try:
                start = datetime.strptime(stamp, '%Y%m%dT%H%M').replace(tzinfo=timezone.utc)
            except ValueError:
                return False
            if not -5 <= (clock - start).total_seconds() <= 90:
                return False
            workflow = await db.get(RobotWorkflow, workflow_id)
            if not workflow or not workflow.is_active or workflow.trigger_type != 'SCHEDULE' or not workflow.steps:
                return False
            config = WorkflowExecutionConfig.model_validate(workflow.execution_config or {})
            window = screen_schedule_at(config, start)
            if window is None:
                return False
            _, deadline = window
            db.add(WorkflowRun(
                id=f'{SCREEN_RUN_PREFIX}{uuid.uuid4().hex[:16]}', workflow_id=workflow.id, name=workflow.name,
                robot_id=config.robot_id, schedule_slot=report.slot, status='RUNNING', owner=owner,
                started_at=now, heartbeat_at=now, created_at=now, payload={'schedule_end_at': deadline},
            ))
            try:
                await db.commit()
            except IntegrityError:
                await db.rollback()
                winner = await db.scalar(existing)
                return bool(winner and winner.id.startswith(SCREEN_RUN_PREFIX) and winner.owner == owner)
            return True

    def expire_screen_reports(self, now):
        self.screen_reports = {
            key: report for key, report in self.screen_reports.items()
            if now - report[0] < SCREEN_STATUS_TTL
        }
        self.screen_stops = {key: target for key, target in self.screen_stops.items()
                             if key in self.screen_reports}

    def report_screen(self, report: WorkflowScreenReport):
        now = time.monotonic()
        self.expire_screen_reports(now)
        key = (report.source, report.screen_id)
        previous = self.screen_reports.get(key)
        if previous and report.sequence <= previous[1].sequence:
            return False
        if previous is None and len(self.screen_reports) >= MAX_SCREEN_REPORTS:
            oldest = min(self.screen_reports, key=lambda key: self.screen_reports[key][0])
            del self.screen_reports[oldest]
            self.screen_stops.pop(oldest, None)
        self.screen_reports[key] = (now, report)
        target = (report.workflow_id, report.run_id)
        if self.screen_stops.get(key) == target:
            return True
        self.screen_stops.pop(key, None)
        return False

    def active_screen_reports(self):
        self.expire_screen_reports(time.monotonic())
        return {key: report for key, (_, report) in self.screen_reports.items() if report.workflow_id}

    def kiosk_run_status(self, robot_id):
        """Recover a missed notification on the kiosk's regular HTTP heartbeat."""
        if not robot_id:
            return None
        now = time.monotonic()
        for item in self.running.values():
            if item.get('robot_id') != robot_id:
                continue
            snapshot = item.get('screen_snapshot')
            if (snapshot and snapshot['status'] == 'RUNNING' and snapshot['parallel']
                    and snapshot['phase'] in ('MOVING', 'GUEST_HOLD')
                    and now - item['status_sent_at'] <= SCREEN_STATUS_TTL
                    and not item.get('cancel_requested') and item['process'].poll() is None):
                return snapshot
        return None

    async def stop_workflow(self, workflow_id, repo):
        for run_id in await repo.list_active_run_ids(workflow_id):
            self.signal_run_stop(run_id)
            await self.request_run_stop(repo.db, run_id)
        for key, report in self.active_screen_reports().items():
            if report.workflow_id == workflow_id and not report.run_id:
                self.screen_stops[key] = (workflow_id, None)

    async def current_workflows(self, include_route=False, robot_id=None):
        async with self.sessions() as db:
            stmt = select(WorkflowRun).where(WorkflowRun.status.in_(ACTIVE_RUN_STATUSES))
            if robot_id:
                stmt = stmt.where(WorkflowRun.active_robot_id == robot_id)
            else:
                stmt = stmt.where(WorkflowRun.active_robot_id.is_not(None))
            active_runs = (await db.scalars(stmt.order_by(WorkflowRun.created_at.desc()))).all()
        run = active_runs[0] if active_runs else None
        robot = None
        if run:
            steps = run.payload.get('steps') or []
            pending = run.status in ('PENDING', LOCAL_PENDING)
            index = None if pending else run.current_step_index
            step = steps[index] if index is not None and 0 <= index < len(steps) else {}
            params = step.get('params') or {}
            robot = {
                'run_id': run.id, 'robot_id': run.robot_id,
                'workflow_id': run.workflow_id, 'workflow_name': run.name,
                'map_id': run.payload.get('map_id'),
                'status': 'PENDING' if pending else run.status,
                'step_index': index, 'step_title': step.get('title'),
                'step_id': params.get('source_route_step_id') or step.get('step_id'),
                'has_looping_route': has_looping_route(steps),
                'looping_route_active': params.get('route_forever') is True,
                'has_guest_lane': bool((run.payload.get('lanes') or {}).get('guest')),
            }
            if include_route:
                robot['route'] = current_route_snapshot(steps, index, run.payload.get('map_id'))

        active_ids = {report.workflow_id for report in self.active_screen_reports().values()}
        for active_run in active_runs:
            active_ids.add(active_run.workflow_id)
        result = {'robot': robot, 'active_workflow_ids': sorted(active_ids)}
        for source in ('kiosk', 'phone_test'):
            reports = (entry for entry in self.screen_reports.values() if entry[1].source == source)
            latest = max(reports, key=lambda entry: (bool(entry[1].workflow_id), entry[0]), default=None)
            if latest is None:
                result[source] = None
            else:
                report = latest[1]
                result[source] = {
                    'workflow_id': report.workflow_id, 'workflow_name': report.workflow_name,
                    'status': ('CANCELLING' if (source, report.screen_id) in self.screen_stops
                               else 'RUNNING' if report.workflow_id else 'IDLE'),
                    'run_id': report.run_id,
                    'step_index': report.step_index, 'step_title': report.step_title,
                    'step_id': report.step_id,
                    'conversation_activity': report.conversation_activity,
                }
        return result

    def signal_run_stop(self, run_id):
        item = self.running.get(run_id)
        if item is not None:
            # An explicit stop must not wait for a database round trip.
            item['cancel_requested'] = True
            self.refresh_control(item)

    async def request_run_stop(self, db, run_id):
        if run_id.startswith(SCREEN_RUN_PREFIX):
            return
        # Conditional updates prevent a simultaneous worker claim from losing cancellation.
        await db.execute(update(WorkflowRun).where(WorkflowRun.id == run_id,
                         WorkflowRun.status.in_(['PENDING', LOCAL_PENDING]))
                         .values(status='CANCELLED', active_robot_id=None, completed_at=datetime.utcnow()))
        await db.execute(update(WorkflowRun).where(WorkflowRun.id == run_id, WorkflowRun.status == 'RUNNING')
                         .values(status='CANCELLING'))

    async def cancel(self, run_id):
        self.signal_run_stop(run_id)
        async with self.sessions() as db:
            await self.request_run_stop(db, run_id)
            await db.commit()
            run = await db.get(WorkflowRun, run_id)
            if run and run.owner == 'pi-kiosk' and run.status == 'CANCELLING':
                from app.services.hardware.pi_sync import pi_sync
                state = pi_sync.bridge.get_mission_status()
                if (run.robot_id == pi_sync.profile and state.get("online")
                        and state.get("mission_id") == run_id.removeprefix("GUIDE-")
                        and state.get("state") in ("STARTING", "RUNNING")):
                    await asyncio.to_thread(pi_sync.bridge.publish_system_command, "stop", wait_ack_sec=1)
            return run_view(run) if run else None

    def start(self):
        self.directory.mkdir(parents=True, exist_ok=True)
        self.control_task = asyncio.create_task(self.control_loop())
        self.battery_task = asyncio.create_task(self.battery_loop())
        self.monitor_task = asyncio.create_task(self.monitor_loop())
        self.task = asyncio.create_task(self.loop())

    async def close(self):
        tasks = [task for task in (self.task, self.control_task, self.battery_task, self.monitor_task) if task is not None]
        for task in tasks:
            task.cancel()
        for task in tasks:
            try:
                await task
            except asyncio.CancelledError:
                pass
        # Do not release the DB reservation before the ROS worker has stopped.
        # Its lease also expires after 10 s if the backend is killed abruptly.
        for item in self.running.values():
            item['cancel_requested'] = True
            self.refresh_control(item)

    def active_guest_step(self, item):
        if item.get('phase') != 'MOVING' or not item.get('guest_sources'):
            return None
        now = time.monotonic()
        reports = (entry for entry in self.screen_reports.values()
                   if entry[1].source == 'kiosk' and entry[1].run_id == item['run_id']
                   and now - entry[0] < SCREEN_STATUS_TTL)
        latest = max(reports, key=lambda entry: entry[0], default=None)
        if latest and latest[1].step_id in item['guest_sources']:
            return latest[1].step_id
        return None

    def escort_hold_id(self, run_id, map_id, communicate_step_id=None, previous_id=None):
        item = self.running.get(run_id)
        if (not item or item.get('phase') != 'GUEST_HOLD' or item.get('map_id') != map_id
                or item['guest']['done'] or item.get('cancel_requested')
                or item['process'].poll() is not None):
            return None
        previous = item.get('guest_escort')
        if previous or previous_id:
            if (not previous or previous['command']['id'] != previous_id
                    or previous.get('step_id') != communicate_step_id
                    or previous['view']['status'] != 'WAITING_RETURN'
                    or previous['command'].get('finish_wait')
                    or previous['command'].get('wait_until', 0) <= time.time() + 0.5):
                return None
        guest_steps = (item.get('lanes') or {}).get('guest') or []
        if communicate_step_id:
            step = next((step for step in guest_steps if step.get('step_id') == communicate_step_id
                         and step.get('type') == 'COMMUNICATE'), None)
            if step is None:
                return None
            params = step.get('params') or {}
            if 'escort_route_step_id' in params:
                target = params['escort_route_step_id']
                if not target or target != item.get('escort_route_step_id'):
                    return None
        elif any(step.get('type') == 'COMMUNICATE' and 'escort_route_step_id' in (step.get('params') or {})
                 for step in guest_steps):
            return None
        return item.get('escort_hold_id')

    def start_guest_escort(self, run_id, hold_id, map_id, escort_id, target, expires_at, *,
                           communicate_step_id=None, previous_id=None):
        if existing := self.guest_escorts.get(escort_id):
            return existing['view']
        if not hold_id or self.escort_hold_id(run_id, map_id, communicate_step_id, previous_id) != hold_id:
            raise ValueError('Robot đã rời phiên trò chuyện hoặc đang bận dẫn đường.')
        item = self.running[run_id]
        steps = (item.get('lanes') or {}).get('guest') or []
        params = next((step.get('params') or {} for step in steps
                       if step.get('step_id') == communicate_step_id), {})
        arrival_wait = params.get('escort_arrival_wait_sec', 10)
        if type(arrival_wait) is not int or not 0 <= arrival_wait <= 60:
            arrival_wait = 10
        escort = {
            'command': {'id': escort_id, 'hold_id': hold_id, 'target': target, 'cancel': False,
                        'arrival_wait_sec': arrival_wait},
            'view': {'id': escort_id, 'patrol_run_id': run_id, 'status': 'PENDING'},
            'expires_at': expires_at, 'step_id': communicate_step_id,
        }
        if previous_id:
            escort['command']['previous_id'] = previous_id
            item['guest_escort']['view']['status'] = 'COMPLETED'
        self.guest_escorts[escort_id] = item['guest_escort'] = escort
        if previous_id:
            self.refresh_control(item)
        return escort['view']

    def guest_escort_status(self, escort_id, *, cancel=False):
        escort = self.guest_escorts.get(escort_id)
        if not escort:
            return None
        view = escort['view']
        if cancel and view['status'] in {'PENDING', 'RUNNING', 'CANCELLING'}:
            escort['command']['cancel'] = True
            view['status'] = 'CANCELLING'
            if item := self.running.get(view['patrol_run_id']):
                self.refresh_control(item)
        elif cancel and view['status'] in {'ARRIVED', 'WAITING_RETURN'}:
            item = self.running.get(view['patrol_run_id'])
            if item and item.get('guest_escort') is escort:
                escort['command']['finish_wait'] = True
                self.refresh_control(item)
        return view

    def guest_escort_arrival_spoken(self, escort_id):
        escort = self.guest_escorts.get(escort_id)
        if not escort or escort['view']['status'] != 'ARRIVED':
            return
        item = self.running.get(escort['view']['patrol_run_id'])
        if not item or item.get('guest_escort') is not escort:
            return
        escort['command']['arrival_spoken'] = True
        if escort['view'].get('accepts_followup'):
            escort['command']['wait_until'] = time.time() + escort['command']['arrival_wait_sec']
        escort['view']['status'] = 'WAITING_RETURN'
        self.refresh_control(item)

    def guest_escort_turn(self, escort_id, processing):
        """Only a real guest turn pauses the configured reply timer. Status polls never renew it."""
        escort = self.guest_escorts.get(escort_id)
        if not escort:
            return False
        run_id = escort['view']['patrol_run_id']
        item = self.running.get(run_id)
        if not item or not self.escort_hold_id(run_id, item['map_id'], escort.get('step_id'), escort_id):
            return False
        command = escort['command']
        command['wait_until'] = time.time() + (45 if processing else command['arrival_wait_sec'])
        self.refresh_control(item)
        return True

    async def current_escort_navigation(self, run_id):
        item = self.running.get(run_id)
        if not item or item['process'].poll() is not None or item.get('cancel_requested'):
            return None
        escort = item.get('guest_escort')
        if escort:
            escort_id = escort['command']['id']
            status = escort['view']['status']
        elif run_id.startswith('GUIDE-'):
            escort_id, status = run_id, 'RUNNING'
        else:
            return None
        if status in TERMINAL:
            return None

        view = {'map_id': item['map_id'], 'status': status, 'navigation': None}
        leg = {'RUNNING': 'outbound', 'RETURNING': 'returning'}.get(status)
        if leg:
            try:
                path = item['control'].with_suffix('.navigation.json')
                snapshot = json.loads(await asyncio.to_thread(path.read_text, encoding='utf-8'))
                if (snapshot['escort_id'] == escort_id and snapshot['map_id'] == item['map_id']
                        and snapshot['leg'] == leg and 0 <= time.time() - snapshot['at'] < 4):
                    view['navigation'] = snapshot
            except (OSError, ValueError, KeyError, TypeError):
                pass
        return view

    def apply_escort_event(self, item, event):
        kind = event['type']
        if kind == 'GUEST_HOLD':
            item['escort_hold_id'] = event.get('escort_hold_id')
            item['escort_route_step_id'] = event.get('escort_route_step_id')
        escort = item.get('guest_escort')
        if kind in {'GUEST_RESUME', 'EVENT_TRIGGERED', 'FAILED', 'CANCELLED', 'COMPLETED'}:
            item.pop('escort_hold_id', None)
            item.pop('escort_route_step_id', None)
            item.pop('guest_escort', None)
            if escort and escort['view']['status'] not in TERMINAL:
                escort['view']['status'] = 'CANCELLED' if kind == 'CANCELLED' else 'FAILED'
        elif escort and event.get('escort_id') == escort['command']['id']:
            view = escort['view']
            if kind == 'GUEST_ESCORT_STARTED' and not escort['command']['cancel']:
                view['status'] = 'RUNNING'
            elif kind == 'GUEST_ESCORT_ARRIVED':
                view['status'] = 'ARRIVED'
                view['accepts_followup'] = bool(event.get('accepts_followup') and escort['command'].get('arrival_wait_sec'))
            elif kind == 'GUEST_ESCORT_RETURNING':
                view.update(status='RETURNING', escort_result=event['escort_result'])
            elif kind == 'GUEST_ESCORT_FINISHED':
                view['status'] = event['escort_result']

    def refresh_control(self, item):
        now = time.time()
        # The local heartbeat is independent of scheduler/DB latency, but it
        # cannot keep authorizing motion indefinitely if DB ownership is lost.
        confirmed = item.get('db_confirmed_at')
        authorization_left = (0.0 if confirmed is None else
                              DATABASE_AUTHORIZATION_SECONDS - (time.monotonic() - confirmed))
        if authorization_left <= 0:
            item['cancel_requested'] = True
            item['stop_reason'] = (
                f'Backend không xác nhận được quyền quản lý lượt chạy trong {int(DATABASE_AUTHORIZATION_SECONDS)} giây.'
            )
        if not item.get('cancel_requested') and item.get('robot_id'):
            from app.services.hardware.mqtt_bridge import mqtt_bridge
            sensors = mqtt_bridge.get_latest_sensors(robot_id=item['robot_id'])
            if live_undervoltage(sensors, item['robot_id'], mqtt_bridge.robot_id):
                item['cancel_requested'] = True
                item['stop_reason'] = 'Pi báo thiếu áp. Kiểm tra nguồn trước khi tiếp tục.'
        deadline = item.get('schedule_end_at')
        expires_at = now + max(0.0, min(LEASE_SECONDS, authorization_left))
        if deadline is not None:
            expires_at = min(expires_at, deadline)
        item['control_sequence'] = item.get('control_sequence', 0) + 1
        control = {
            'cancel': bool(item.get('cancel_requested')),
            'expires_at': expires_at,
            'issued_at': now, 'sequence': item['control_sequence'],
            'stop_reason': item.get('stop_reason'),
        }
        if item.get('parallel'):
            control.update(guest_control_fields(item['guest']))
            control['guest_screen_step_id'] = self.active_guest_step(item)
            if escort := item.get('guest_escort'):
                control['guest_escort'] = escort['command']
        if item.get('battery'):
            control['battery_percent'], control['battery_at'] = item['battery']
        if item.get('battery_speech_done'):
            control['battery_speech_done'] = item['battery_speech_done']
        atomic_json(item['control'], control)

    def report_battery_speech_done(self, run_id, presentation_id):
        item = self.running.get(run_id)
        if (not item or item.get('phase') != 'CHARGING' or item.get('cancel_requested')
                or item['process'].poll() is not None):
            return False
        if (item.get('battery_presentation') or {}).get('id') != presentation_id:
            return False
        item['battery_speech_done'] = presentation_id
        return True

    def report_guest(self, robot_id, state, idle_ms, *, run_id=None, hold_id=None, source='SCREEN', step_id=None):
        """Robot screen: REQUEST stops the vehicle, ENGAGED renews the hold, DONE releases it."""
        if not run_id or (source != 'SCREEN' and state != 'REQUEST'):
            return {'accepted': False, 'run_id': None}
        item = self.running.get(run_id)
        if not item or not item.get('parallel') or item.get('robot_id') != robot_id \
                or item['process'].poll() is not None:
            return {'accepted': False, 'run_id': None}
        if item.get('lanes') is not None and not item['lanes'].get('guest'):
            return {'accepted': False, 'run_id': run_id}  # nobody would talk to the guest
        if state == 'REQUEST':
            if not step_id or step_id != self.active_guest_step(item) or item.get('cancel_requested'):
                return {'accepted': False, 'run_id': run_id}
        accepted = apply_guest_report(item['guest'], item.get('phase'), state, idle_ms,
                                      max(item['parallel'].get('no_interaction_sec', 300), 300), time.time(),
                                      hold_id=hold_id)
        if accepted:
            if state == 'REQUEST':
                item['guest'].update(request_source=source, request_step_id=step_id)
            self.refresh_control(item)
        return {'accepted': accepted, 'run_id': run_id, 'hold_id': item['guest'].get('hold_id')}

    async def publish_status(self, run, item, force=False):
        """Tell the robot screen on a phase change, and every 10 s so a reopened screen catches up."""
        if not item.get('parallel') and not item.get('battery_branch'):
            return
        now = time.monotonic()
        presentation = item.get('battery_presentation') or {}
        guest = item.get('guest') or {}
        status_key = (item.get('phase'), presentation.get('version'), guest.get('hold_id'), guest.get('done'))
        if not force and item.get('status_key_sent') == status_key \
                and now - item.get('status_sent_at', -STATUS_REFRESH_SECONDS) < STATUS_REFRESH_SECONDS:
            return
        item['status_key_sent'], item['status_sent_at'] = status_key, now
        item['status_seq'] = item.get('status_seq', 0) + 1
        try:
            snapshot = status_payload(run, item)
            item['screen_snapshot'] = snapshot
            from app.services.notification_manager import notification_manager
            await asyncio.wait_for(
                notification_manager.broadcast_to_department(None, snapshot),
                timeout=STATUS_SEND_TIMEOUT_SECONDS,
            )
        except Exception:
            logger.exception('Cannot publish workflow run status %s', run.id)

    async def control_loop(self):
        while True:
            for run_id, item in list(self.running.items()):
                if item['process'].poll() is not None:
                    continue
                try:
                    self.refresh_control(item)
                except OSError:
                    # Failed file writes do not extend the worker's previous lease.
                    logger.exception('Cannot renew workflow control %s', run_id)
            await asyncio.sleep(CONTROL_INTERVAL_SECONDS)

    async def monitor_loop(self):
        # Renew ownership even while the scheduler is checking localization or schedules.
        while True:
            for run_id in list(self.running):
                try:
                    await self.monitor(run_id)
                except Exception:
                    logger.exception('Cannot monitor workflow run %s', run_id)
            await asyncio.sleep(CONTROL_INTERVAL_SECONDS)

    async def battery_loop(self):
        while True:
            items = [item for item in list(self.running.values()) if item.get('battery_branch')]
            if items:
                percent = await run_percent()
                for item in items:
                    if percent is not None:
                        item['battery'] = (percent, time.time())
            await asyncio.sleep(POLL_SECONDS)

    def simulate_battery(self, percent):
        """Pretend the battery is at percent (None: back to the Pi's estimate) for the active runs."""
        simulation.set(percent)
        for item in list(self.running.values()):
            if item.get('battery_branch'):
                # Never leave a pretended value behind: without one the branch does not trigger.
                item['battery'] = None if percent is None else (percent, time.time())
                self.refresh_control(item)

    def _worker_command(self, *args):
        if os.name == 'nt':
            from app.services.hardware.ros2_runtime_service import ros2_runtime_service
            return ros2_runtime_service._wsl_command('run_workflow.sh', *args)
        return ['bash', str(self.root / 'robot/ros2_configs/run_workflow.sh'), *args]

    def _probe_worker_map(self, route=False):
        from app.services.hardware.ros2_runtime_service import Ros2RuntimeError
        args = ['--probe-localization']
        if route:
            args.append('--route')
        try:
            result = subprocess.run(self._worker_command(*args),
                                    capture_output=True, encoding='utf-8', errors='replace', timeout=7,
                                    creationflags=int(getattr(subprocess, 'CREATE_NO_WINDOW', 0)))
        except (OSError, subprocess.TimeoutExpired, Ros2RuntimeError):
            return None
        if result.returncode != 0:
            return None
        prefix = 'HCROBOT_READY_MAP='
        return next((line[len(prefix):] for line in result.stdout.splitlines() if line.startswith(prefix)), None)

    async def can_execute(self, map_id):
        """Claim only runs for the map this worker can see, with an explicit config override."""
        forced = os.getenv('WORKFLOW_WORKER')
        if forced is not None and forced.strip():
            return forced.strip().lower() in {'1', 'true', 'yes', 'on'}
        return await self.localized_map() == map_id and map_id is not None

    async def localized_map(self):
        if time.monotonic() - self._worker_checked_at >= WORKER_CHECK_SECONDS:
            self._worker_map = await asyncio.to_thread(self._probe_worker_map)
            self._worker_checked_at = time.monotonic()
        return self._worker_map

    async def loop(self):
        while True:
            try:
                now = time.time()
                self.guest_escorts = {key: escort for key, escort in self.guest_escorts.items()
                                      if escort['expires_at'] > now}
                self._periodic_tick = True
                try:
                    await self.tick()
                finally:
                    self._periodic_tick = False
            except Exception:
                logger.exception('Workflow scheduler tick failed')
            sleep_sec = ACTIVE_TICK_SECONDS if (self.running or self._has_active_db_runs) else IDLE_TICK_SECONDS
            await asyncio.sleep(sleep_sec)

    async def tick(self):
        periodic = self._periodic_tick
        clock = datetime.now(timezone.utc)
        now = clock.replace(tzinfo=None)
        epoch = clock.timestamp()
        mono = time.monotonic()
        run_stale_check = (
            not periodic
            or self._has_active_db_runs
            or bool(self.running)
            or (mono - self._last_stale_check_at) >= STALE_CHECK_INTERVAL_SECONDS
        )
        run_schedule_check = (
            not periodic
            or (mono - self._last_schedule_check_at) >= SCHEDULE_CHECK_INTERVAL_SECONDS
        )
        pending_statuses = ('PENDING', LOCAL_PENDING)
        async with self.sessions() as db:
            if run_stale_check:
                self._last_stale_check_at = mono
                await db.execute(update(WorkflowRun).where(
                    WorkflowRun.status.in_(['RUNNING', 'CANCELLING']),
                    WorkflowRun.heartbeat_at < now - timedelta(seconds=STALE_HEARTBEAT_SECONDS),
                ).values(status=case((WorkflowRun.status == 'CANCELLING', 'CANCELLED'), else_='FAILED'),
                         active_robot_id=None, completed_at=now, error=case(
                    (WorkflowRun.id.startswith(SCREEN_RUN_PREFIX), 'Màn hình robot mất kết nối trước khi xác nhận kết thúc.'),
                    (WorkflowRun.status == 'CANCELLING', 'Đã yêu cầu dừng trước khi bộ thực thi mất kết nối.'),
                    else_='Bộ thực thi mất kết nối; lượt chạy không được tự tiếp tục.',
                )))
                for status, error in (('PENDING', NO_WORKER_ERROR), (LOCAL_PENDING, NO_LOCAL_WORKER_ERROR)):
                    await db.execute(update(WorkflowRun).where(
                        WorkflowRun.status == status,
                        WorkflowRun.created_at < now - timedelta(seconds=PENDING_TIMEOUT_SECONDS),
                    ).values(status='FAILED', active_robot_id=None, completed_at=now, error=error))
                await db.commit()

            if run_schedule_check:
                self._last_schedule_check_at = mono
                workflows = (await db.scalars(select(RobotWorkflow).where(
                    RobotWorkflow.is_active.is_(True), RobotWorkflow.trigger_type == 'SCHEDULE'))).all()
                repo = WorkflowRepository(db)
                for workflow in workflows:
                    try:
                        if not due_schedule(workflow, datetime.now(timezone.utc)):
                            continue
                        locked = await repo.get_for_update(workflow.id)
                        clock = datetime.now(timezone.utc)
                        schedule = due_schedule(locked, clock) if locked else None
                        if locked is not None and schedule:
                            slot, end_at = schedule
                            config = WorkflowExecutionConfig.model_validate(locked.execution_config or {})
                            active = await db.scalar(select(WorkflowRun.payload)
                                                     .where(WorkflowRun.active_robot_id == config.robot_id))
                            previous_end = (active or {}).get('schedule_end_at')
                            # Leave the reservation with the outgoing run until its worker confirms the stop.
                            handoff = previous_end is not None and 0 <= clock.timestamp() - previous_end < SCHEDULE_HANDOFF_SECONDS
                            if not handoff:
                                await self.enqueue(locked, repo, robot_id=config.robot_id, slot=slot, schedule_end_at=end_at)
                        await db.commit()
                    except ValueError as exc:
                        logger.warning('Invalid scheduled workflow %s: %s', workflow.id, exc)
                        await db.commit()

            # Single query for pending/claimable runs (avoids double-fetching WorkflowRun.payload every tick)
            pending = (await db.scalars(select(WorkflowRun).where(
                WorkflowRun.status.in_(pending_statuses)
            ))).all()
            claimable = (WorkflowRun.status == 'PENDING') | (
                (WorkflowRun.status == LOCAL_PENDING) & (WorkflowRun.owner == self.owner))
            has_pending = False
            for run in pending:
                deadline = (run.payload or {}).get('schedule_end_at')
                if deadline is not None and deadline <= epoch:
                    await db.execute(update(WorkflowRun).where(
                        WorkflowRun.id == run.id,
                        WorkflowRun.status.in_(pending_statuses),
                    ).values(
                        status='CANCELLED', active_robot_id=None, completed_at=now,
                        error=SCHEDULE_END,
                    ))
                    await db.commit()
                    continue
                has_pending = True
                if run.status == LOCAL_PENDING and run.owner != self.owner:
                    continue
                if not await self.can_execute((run.payload or {}).get('map_id')):
                    continue  # leave it to the backend that can see this map
                claimed = await db.execute(update(WorkflowRun).where(
                    WorkflowRun.id == run.id, claimable,
                ).values(status='RUNNING', owner=self.owner, heartbeat_at=now, started_at=now))
                await db.commit()
                if getattr(claimed, "rowcount", 0):
                    await self.launch(run)
            self._has_active_db_runs = has_pending or bool(self.running)

    async def launch(self, run):
        if run.schedule_slot or run.payload.get('manual'):
            try:
                # A scheduled/queued run may have waited for localization. Re-read
                # the route, zones and maps before handing control to the worker.
                async with self.sessions() as db:
                    repo = WorkflowRepository(db)
                    wf = await repo.get_by_id(run.workflow_id)
                    if not wf or not wf.is_active:
                        raise ValueError("Workflow đã bị xóa hoặc tắt.")
                    current, _ = await self.validated_plan(wf, repo, run.robot_id, run.payload['map_id'])
                if not current.get('map_revision') or plan_revision(current) != plan_revision(run.payload):
                    raise ValueError("Workflow, bản đồ hoặc tuyến đã đổi. Kiểm tra lại trước khi chạy.")
                require_ready(self.vehicle_checks(run.robot_id))
            except ValueError as exc:
                await self.finish(run.id, 'FAILED', str(exc))
                return
        deadline = run.payload.get('schedule_end_at')
        now = time.time()
        if deadline is not None and deadline <= now:
            await self.finish(run.id, 'CANCELLED', SCHEDULE_END)
            return
        request = self.directory / f'{run.id}.json'
        control = self.directory / f'{run.id}.control.json'
        events = self.directory / f'{run.id}.events.jsonl'
        from app.core.config import settings
        snapshot = dict(run.payload)
        snapshot.pop("standby_version", None)
        # Scheduled runs must still honor the backend clock even during an outage.
        if settings.HCROBOT_ROUTE_STANDBY and deadline is None and any(
                (step.get("params") or {}).get("source_route_id") for step in snapshot["steps"]):
            from app.services.hardware.pi_map import navigation_map
            try:
                _, snapshot["standby_version"] = await asyncio.to_thread(navigation_map, snapshot["map_id"])
            except (OSError, ValueError) as exc:
                await self.finish(run.id, "FAILED", str(exc))
                return
        atomic_json(request, snapshot)
        expires_at = min(now + LEASE_SECONDS, deadline) if deadline is not None else now + LEASE_SECONDS
        atomic_json(control, {'cancel': False, 'expires_at': expires_at})
        from app.services.hardware.ros2_runtime_service import ros2_runtime_service
        args = [str(request), str(control), str(events)]
        if os.name == 'nt':
            args = [ros2_runtime_service._to_wsl_path(Path(p)) for p in args]
        if run.payload.get("resume"):
            # An older worker would ignore the cursor in JSON and start from zero.
            # It must fail to open the request instead of driving the full route.
            args.insert(0, '--resume')
        command = self._worker_command(*args)
        try:
            log = open(self.directory / f'{run.id}.log', 'ab')
            try:
                options = {"env": ros2_runtime_service._mqtt_environment()} if snapshot.get("standby_version") else {}
                process = subprocess.Popen(command, **options, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                           creationflags=int(getattr(subprocess, 'CREATE_NO_WINDOW', 0)))
            finally:
                log.close()
            parallel = (run.payload.get('config') or {}).get('parallel')
            parallel = parallel if parallel and parallel.get('enabled') else None
            self.running[run.id] = dict(process=process, control=control, events=events, offset=0, terminal=None,
                                       db_confirmed_at=time.monotonic(), cancel_requested=False,
                                       run_id=run.id, robot_id=run.robot_id, map_id=run.payload.get('map_id'),
                                       schedule_end_at=deadline,
                                       parallel=parallel, lanes=run.payload.get('lanes'),
                                       guest_sources=guest_source_step_ids(run.payload.get('lanes') or {}),
                                       battery_branch=has_battery_branch(run.payload.get('config')),
                                       battery_custom=any(s['type'] in BATTERY_PRESENTATION_TYPES for s in run.payload['steps']),
                                       phase='MOVING', guest=new_guest_state())
        except OSError as exc:
            await self.finish(run.id, 'FAILED', str(exc))

    async def finish(self, run_id, status, error=None):
        async with self.sessions() as db:
            run = await db.get(WorkflowRun, run_id)
            terminal = case((WorkflowRun.status == 'CANCELLING', 'CANCELLED'), else_=status)
            res = await db.execute(update(WorkflowRun).where(WorkflowRun.id == run_id, WorkflowRun.owner == self.owner,
                                                             WorkflowRun.status.in_(['RUNNING', 'CANCELLING']))
                                   .values(status=terminal, error=error, active_robot_id=None, completed_at=datetime.utcnow()))
            if run is not None and res.rowcount:
                await db.refresh(run)
                status = run.status
            await db.commit()
        if getattr(res, 'rowcount', 0) and run is not None:
            level = 'ERROR' if status == 'FAILED' else ('WARNING' if status == 'CANCELLED' else 'INFO')
            suffix = f" ({error})" if error else ""
            self._emit_robot_log(
                event_type='WORKFLOW_RUN_FINISHED',
                robot_id=run.robot_id,
                level=level,
                message=f"[{run.robot_id}] Workflow '{run.name}' kết thúc với trạng thái {status}{suffix}.",
                metadata={
                    'run_id': run.id,
                    'workflow_id': run.workflow_id,
                    'workflow_name': run.name,
                    'map_name': (run.payload or {}).get('map_id'),
                    'status': status,
                    'error': error,
                },
            )

    async def monitor(self, run_id):
        item = self.running[run_id]
        alerts = []
        async with self.sessions() as db:
            run = await db.get(WorkflowRun, run_id)
            cancel = run is None or run.status != 'RUNNING' or run.owner != self.owner
            if cancel:
                item['cancel_requested'] = True
            else:
                item['db_confirmed_at'] = time.monotonic()
            self.refresh_control(item)
            if run and run.owner == self.owner and run.status in {'RUNNING', 'CANCELLING'}:
                run.heartbeat_at = datetime.utcnow()
                offset = item['offset']
                terminal = item['terminal']
                if item['events'].exists():
                    with item['events'].open(encoding='utf-8') as stream:
                        stream.seek(offset)
                        while True:
                            line = stream.readline()
                            if not line or not line.endswith('\n'):
                                break
                            event = json.loads(line)
                            offset = stream.tell()
                            run.events = [*(run.events or [])[-99:], event]
                            run.payload = {**advance_checkpoint(run.payload, event), "event_offset": offset}
                            if event["type"] == "PI_STANDBY":
                                run.payload = {**run.payload, "pi_standby": event}
                            run.current_step_index = event.get('step_index', run.current_step_index)
                            run.round_index = event.get('round_index', run.round_index)
                            item['phase'] = run_phase(item.get('phase'), event['type'])
                            self.apply_escort_event(item, event)
                            if item['phase'] == 'CHARGING':
                                item['battery_branch_triggered'] = True
                            if event['type'] == 'EVENT_TRIGGERED' and not run.error:
                                run.error = battery_stop_reason(event)
                                item['alert_sent'] = True
                                alerts.append(await add_workflow_alert(db, run, 'Workflow dừng tuyến do pin yếu', 'UrgentAlert'))
                            if event['type'] == 'ROBOT_STUCK' and not item.get('stuck_alert_sent'):
                                item['stuck_alert_sent'] = True
                                item['alert_sent'] = True
                                stuck_msg = event.get('message') or 'Robot bị kẹt do vật cản trên tuyến, cần Admin hỗ trợ.'
                                alerts.append(
                                    await add_workflow_alert(
                                        db,
                                        run,
                                        '[KẸT] Robot bị kẹt khi chạy workflow',
                                        'UrgentAlert',
                                        detail=f'{stuck_msg} Vui lòng kiểm tra hoặc lái tay robot ra chỗ thoáng.',
                                        request_type='robot_stuck',
                                    )
                                )
                            if event['type'] in {'ROUTE_TRACKING', 'STEP_COMPLETED'}:
                                item['stuck_alert_sent'] = False
                            if event['type'] == 'STEP_STARTED':
                                item['step_title'] = event.get('message')
                                if item['phase'] == 'CHARGING' and item.get('battery_custom'):
                                    step = run.payload['steps'][event['step_index']]
                                    if step['type'] in BATTERY_PRESENTATION_TYPES:
                                        presentation = {**(item.get('battery_presentation') or {}),
                                                        'step': step, 'version': offset,
                                                        'id': event.get('battery_presentation_id')}
                                        if 'battery_show_index' in event:
                                            presentation['show'] = run.payload['steps'][event['battery_show_index']]
                                        elif step['type'] == 'SHOW':
                                            presentation['show'] = step
                                        item['battery_presentation'] = presentation
                            if event['type'] in {'GUEST_HOLD', 'GUEST_RESUME'} and item.get('guest'):
                                if event['type'] == 'GUEST_HOLD':
                                    # The event offset is stable for older executors without an ID.
                                    hold_id = event.get('guest_hold_id') or event.get('escort_hold_id') or f'event-{offset}'
                                    begin_guest_hold(item['guest'], hold_id)
                                else:
                                    clear_guest_hold(item['guest'])
                                if item.get('parallel'):
                                    self.refresh_control(item)
                            if event['type'] == 'STEP_COMPLETED':
                                run.completed_steps += 1
                            if event['type'] in {'COMPLETED', 'FAILED', 'CANCELLED'}:
                                terminal = event
                                if event['type'] == 'FAILED' and not item.get('alert_sent'):
                                    item['alert_sent'] = True
                                    fail_msg = str(event.get('message') or 'Workflow dừng đột ngột do lỗi di chuyển.')
                                    lower_msg = fail_msg.lower()
                                    is_stuck_fail = any(
                                        k in lower_msg
                                        for k in ('kẹt', 'chắn', 'vật cản', 'không đi tiếp', 'quá thời gian', 'lách', 'nav2')
                                    )
                                    alerts.append(
                                        await add_workflow_alert(
                                            db,
                                            run,
                                            '[KẸT] Robot bị kẹt / dừng tuyến workflow' if is_stuck_fail else 'Workflow dừng do sự cố',
                                            'UrgentAlert',
                                            detail=fail_msg,
                                            request_type='robot_stuck' if is_stuck_fail else 'workflow_run',
                                        )
                                    )
                await db.commit()
                item.update(offset=offset, terminal=terminal)
                if alerts:
                    from app.api.v1.endpoints.operations.shared import queue_notification_broadcast
                    for notif in alerts:
                        queue_notification_broadcast(notif)
                await self.publish_status(run, item)
        if item['process'].poll() is not None:
            event = item['terminal'] or {'type': 'FAILED', 'message': 'ROS worker dừng mà chưa xác nhận kết quả.'}
            self.apply_escort_event(item, event)
            error = event.get('message') if event['type'] != 'COMPLETED' else None
            if run is not None and run.error:
                error = f'{run.error} {error}' if error else run.error
            await self.finish(run_id, event['type'], error)
            if run is not None:
                item['phase'] = 'DONE'
                run.status = event['type']
                await self.publish_status(run, item, force=True)
            del self.running[run_id]


workflow_runtime = WorkflowRuntime()
