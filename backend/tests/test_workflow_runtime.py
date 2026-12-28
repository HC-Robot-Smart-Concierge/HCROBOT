"""Exercise real SQL constraints and runtime transitions without starting ROS."""
from datetime import datetime, timezone
import asyncio
import json
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from pathlib import Path

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.models.workflow import RobotWorkflow
from app.models.workflow_run import WorkflowRun
from app.models.map import Zone
from app.models.notification import Notification
from app.repositories.workflow_repository import WorkflowRepository
from app.schemas.workflow import WorkflowGuestReport, WorkflowScreenReport
from app.services.workflow_runtime import WorkflowRuntime, due_slot, due_schedule, atomic_json
from app.services.workflow_plan import physical_plan


class AsyncSessionAdapter:
    """Use a real SQLite Session through the same async interface as production."""
    def __init__(self, engine):
        self.session = Session(engine, expire_on_commit=False)
    async def __aenter__(self): return self
    async def __aexit__(self, *args): self.session.close()
    def add(self, obj): self.session.add(obj)
    async def execute(self, stmt): return self.session.execute(stmt)
    async def scalar(self, stmt): return self.session.scalar(stmt)
    async def scalars(self, stmt): return self.session.scalars(stmt)
    async def get(self, model, key, **kwargs): return self.session.get(model, key, **kwargs)
    def get_bind(self): return self.session.get_bind()
    async def commit(self): self.session.commit()
    async def rollback(self): self.session.rollback()
    async def refresh(self, obj): self.session.refresh(obj)


def workflow():
    return RobotWorkflow(id='patrol', name='Patrol', is_active=True, trigger_type='SCHEDULE',
                         execution_config={'execution_mode': 'ROBOT', 'schedules': [
                             {'time': '08:00', 'days': [0], 'timezone': 'Asia/Ho_Chi_Minh'}]},
                         steps=[{'step_id': 'a', 'type': 'MOVE', 'title': 'A', 'params': {
                             'map_id': 'room', 'target_x': 1, 'target_y': 2}}])


@pytest.fixture(autouse=True)
def this_backend_drives_the_robot(monkeypatch):
    # Without it the claim gate probes the real WSL Nav2 stack of the test machine.
    monkeypatch.setenv('WORKFLOW_WORKER', '1')


@pytest.fixture
def runtime(tmp_path):
    engine = create_engine(f'sqlite:///{tmp_path / "runs.sqlite"}')
    for model in (RobotWorkflow, WorkflowRun, Zone, Notification):
        model.__table__.create(engine)
    with Session(engine) as db:
        db.add(workflow())
        db.commit()
    runtime = WorkflowRuntime(lambda: AsyncSessionAdapter(engine), tmp_path)
    runtime.directory.mkdir(parents=True)
    yield runtime
    engine.dispose()


async def enqueue(runtime, slot=None):
    async with runtime.sessions() as db:
        repo = WorkflowRepository(db)
        return await runtime.enqueue(await repo.get_by_id('patrol'), repo, slot=slot)


@pytest.mark.asyncio
async def test_scheduled_run_snapshots_the_localized_maps_route(runtime, monkeypatch):
    geometry = Mock()
    monkeypatch.setattr('app.services.physical_route_geometry.validate_run_routes', geometry)
    monkeypatch.setattr(runtime, 'localized_map', AsyncMock(return_value='map_b'))
    async with runtime.sessions() as db:
        repo = WorkflowRepository(db)
        bindings = {}
        for map_id, count in [('map_a', 1), ('map_b', 3)]:
            route_id = f'route-{map_id}'
            db.add(RobotWorkflow(id=route_id, name=route_id, is_active=True, trigger_type='MANUAL',
                                 steps=[], execution_config={'route': {'map_id': map_id, 'points': [
                                     {'id': 'a', 'name': 'Start', 'x': 1, 'y': 2},
                                     {'id': 'b', 'name': 'End', 'x': 2, 'y': 2},
                                 ]}}))
            bindings[map_id] = {'route_id': route_id, 'repeat_count': count}
        wf = await repo.get_by_id('patrol')
        wf.steps = [{'step_id': 'follow', 'type': 'FOLLOW_ROUTE', 'params': {'route_bindings': bindings}}]
        await db.commit()
        result = await runtime.enqueue(wf, repo, slot='patrol:scheduled')
        saved = await db.get(WorkflowRun, result['id'])
        assert saved.payload['map_id'] == 'map_b'
        assert len(saved.payload['steps']) == 6
        assert geometry.call_args.args[1] == 'map_b'


@pytest.mark.asyncio
async def test_escort_confirmation_id_reserves_robot_once(runtime):
    run_id = 'GUIDE-one-confirmation'
    async with runtime.sessions() as db:
        repo = WorkflowRepository(db)
        wf = await repo.get_by_id('patrol')
        first = await runtime.enqueue(wf, repo, run_id=run_id)
        second = await runtime.enqueue(wf, repo, run_id=run_id)
    assert first['id'] == second['id'] == run_id
    assert (await runtime.get_run(run_id))['status'] == 'PENDING'
    assert len(await runtime.list_runs()) == 1


@pytest.mark.asyncio
async def test_current_workflows_tracks_the_active_robot_run(runtime):
    assert (await runtime.current_workflows())['robot'] is None
    queued = await enqueue(runtime)
    pending = (await runtime.current_workflows())['robot']
    assert pending == {
        'run_id': queued['id'], 'robot_id': 'RC-001',
        'workflow_id': 'patrol', 'workflow_name': 'Patrol', 'status': 'PENDING',
        'step_index': None, 'step_title': None, 'step_id': None,
        'map_id': 'room', 'has_looping_route': False, 'looping_route_active': False, 'has_guest_lane': False,
    }
    async with runtime.sessions() as db:
        run = await db.get(WorkflowRun, queued['id'])
        run.status = 'RUNNING'
        first, *rest = run.payload['steps']
        map_id = run.payload['map_id']
        route_start = {**first, 'params': {**first.get('params', {}), 'source_route_step_id': 'route'}}
        route_end = {
            **route_start, 'step_id': 'route-end',
            'params': {**route_start['params'], 'target_x': 1.5, 'target_y': 2.0},
        }
        run.payload = {
            **run.payload,
            'steps': [route_start, route_end, *rest],
        }
        await db.commit()
    active = (await runtime.current_workflows())['robot']
    assert active == {**pending, 'status': 'RUNNING', 'step_index': 0, 'step_title': 'A', 'step_id': 'route'}
    overlay = (await runtime.current_workflows(include_route=True))['robot']['route']
    assert overlay == {
        'map_id': map_id, 'point_index': 0, 'name': 'A',
        'points': [
            {'x': first['params']['target_x'], 'y': first['params']['target_y']},
            {'x': 1.5, 'y': 2.0},
        ],
    }
    async with runtime.sessions() as db:
        run = await db.get(WorkflowRun, queued['id'])
        run.current_step_index = 1
        await db.commit()
    assert (await runtime.current_workflows(include_route=True))['robot']['route'] == {**overlay, 'point_index': 1}
    async with runtime.sessions() as db:
        run = await db.get(WorkflowRun, queued['id'])
        run.status = 'COMPLETED'
        run.active_robot_id = None
        await db.commit()
    assert (await runtime.current_workflows())['robot'] is None


@pytest.mark.asyncio
async def test_multi_robot_workflow_enqueue_and_current_status_filtering(runtime):
    async with runtime.sessions() as db:
        wf2 = RobotWorkflow(
            id='patrol-rc002',
            name='Patrol RC-002',
            is_active=True,
            trigger_type='MANUAL',
            execution_config={'execution_mode': 'ROBOT', 'robot_id': 'RC-002'},
            steps=[{'step_id': 'a', 'type': 'MOVE', 'title': 'A', 'params': {
                'map_id': 'room', 'target_x': 1, 'target_y': 2}}],
        )
        db.add(wf2)
        await db.commit()
        repo = WorkflowRepository(db)
        run2 = await runtime.enqueue(wf2, repo, robot_id='RC-002')
    assert run2['robot_id'] == 'RC-002'
    all_current = await runtime.current_workflows()
    assert all_current['robot']['robot_id'] == 'RC-002'
    assert 'patrol-rc002' in all_current['active_workflow_ids']
    assert (await runtime.current_workflows(robot_id='RC-002'))['robot']['workflow_id'] == 'patrol-rc002'
    assert (await runtime.current_workflows(robot_id='RC-001'))['robot'] is None


@pytest.mark.asyncio
async def test_screen_workflows_distinguish_phone_tests_and_expire(runtime, monkeypatch):
    import app.services.workflow_runtime as module
    monotonic = Mock(return_value=100)
    monkeypatch.setattr(module, 'time', SimpleNamespace(monotonic=monotonic))
    live = WorkflowScreenReport(
        screen_id='kiosk-1', source='kiosk', sequence=1, workflow_id='ads',
        step_index=0, step_id='talk', conversation_activity='FEEDBACK',
    )
    runtime.report_screen(live)
    runtime.report_screen(WorkflowScreenReport(screen_id='kiosk-2', source='kiosk', sequence=1))
    runtime.report_screen(WorkflowScreenReport(screen_id='test-1', source='phone_test', sequence=1, workflow_id='phone'))
    current = await runtime.current_workflows()
    assert current['robot'] is None
    assert current['kiosk']['workflow_id'] == 'ads'
    assert current['kiosk']['step_index'] == 0
    assert current['kiosk']['step_id'] == 'talk'
    assert current['kiosk']['conversation_activity'] == 'FEEDBACK'
    assert current['phone_test']['workflow_id'] == 'phone'
    assert current['phone_test']['conversation_activity'] is None
    runtime.report_screen(WorkflowScreenReport(screen_id='kiosk-1', source='kiosk', sequence=2))
    runtime.report_screen(live)
    assert (await runtime.current_workflows())['kiosk']['status'] == 'IDLE'
    assert (await runtime.current_workflows())['kiosk']['conversation_activity'] is None
    monotonic.return_value += module.SCREEN_STATUS_TTL
    assert await runtime.current_workflows() == {
        'robot': None, 'kiosk': None, 'phone_test': None, 'active_workflow_ids': [],
    }


def supervised_item(runtime):
    process = Mock()
    process.poll.return_value = None
    return dict(process=process, control=runtime.directory / 'heartbeat.control.json',
                db_confirmed_at=time.monotonic(), cancel_requested=False)


def test_atomic_control_renewal_retries_windows_wsl_sharing_conflict(tmp_path, monkeypatch):
    import app.services.workflow_runtime as module
    path = tmp_path / 'control.json'
    atomic_json(path, {'expires_at': 1})
    original = Path.replace
    attempts = []
    def replace(temporary, target):
        attempts.append(target)
        if len(attempts) < 3:
            raise PermissionError('Windows reader still holds the previous file')
        return original(temporary, target)
    monkeypatch.setattr(Path, 'replace', replace)
    monkeypatch.setattr(module.time, 'sleep', Mock())
    atomic_json(path, {'expires_at': 2})
    assert len(attempts) == 3
    assert json.loads(path.read_text(encoding='utf-8')) == {'expires_at': 2}


def test_permanent_control_write_failure_does_not_corrupt_or_extend_old_lease(tmp_path, monkeypatch):
    import app.services.workflow_runtime as module
    path = tmp_path / 'control.json'
    atomic_json(path, {'expires_at': 1})
    replace = Mock(side_effect=PermissionError('still locked'))
    monkeypatch.setattr(Path, 'replace', replace)
    monkeypatch.setattr(module.time, 'sleep', Mock())
    with pytest.raises(PermissionError):
        atomic_json(path, {'expires_at': 2})
    assert replace.call_count == 20
    assert json.loads(path.read_text(encoding='utf-8')) == {'expires_at': 1}


@pytest.mark.asyncio
async def test_control_and_ownership_keep_renewing_while_scheduler_waits(runtime, monkeypatch):
    import app.services.workflow_runtime as module
    monkeypatch.setattr(module, 'CONTROL_INTERVAL_SECONDS', .01)
    entered = asyncio.Event()
    never_finished_query = asyncio.Event()
    async def slow_tick():
        entered.set()
        await never_finished_query.wait()
    runtime.tick = slow_tick
    view = await enqueue(runtime)
    async with runtime.sessions() as db:
        run = await db.get(WorkflowRun, view['id'])
        run.status, run.owner = 'RUNNING', runtime.owner
        await db.commit()
    item = supervised_item(runtime)
    previous_confirmation = time.monotonic() - 15
    item.update(db_confirmed_at=previous_confirmation, events=runtime.directory / 'empty.events.jsonl')
    runtime.running[view['id']] = item
    runtime.start()
    try:
        await asyncio.wait_for(entered.wait(), 1)
        for _ in range(50):
            await asyncio.sleep(.01)
            if item.get('control_sequence', 0) >= 3 and item['db_confirmed_at'] > previous_confirmation:
                break
        data = json.loads(item['control'].read_text(encoding='utf-8'))
        assert data['sequence'] >= 3
        assert item['db_confirmed_at'] > previous_confirmation
        assert data['cancel'] is False
        assert data['expires_at'] > time.time() + 9
        assert not never_finished_query.is_set()
    finally:
        await runtime.close()
    assert json.loads(item['control'].read_text(encoding='utf-8'))['cancel'] is True


@pytest.fixture(params=['legacy', 'configured'])
def db_authorization_window(request, monkeypatch):
    import app.services.workflow_runtime as module
    if request.param == 'legacy':
        monkeypatch.setattr(module, 'DATABASE_AUTHORIZATION_SECONDS', 20.0)
        monkeypatch.setattr(module, 'STALE_HEARTBEAT_SECONDS', 25.0)
    assert 0 < module.DATABASE_AUTHORIZATION_SECONDS < module.STALE_HEARTBEAT_SECONDS
    return module.DATABASE_AUTHORIZATION_SECONDS


def test_database_ownership_timeout_cannot_keep_renewing_motion_forever(runtime, db_authorization_window):
    item = supervised_item(runtime)
    item['db_confirmed_at'] = time.monotonic() - (db_authorization_window + 1)
    runtime.refresh_control(item)
    data = json.loads(item['control'].read_text(encoding='utf-8'))
    assert data['cancel'] is True
    assert data['expires_at'] <= time.time()
    assert 'quyền quản lý' in data['stop_reason']


def test_control_deadline_stops_before_database_can_reassign_a_stale_run(runtime, db_authorization_window):
    item = supervised_item(runtime)
    item['db_confirmed_at'] = time.monotonic() - (db_authorization_window - 3)
    now = time.time()
    runtime.refresh_control(item)
    data = json.loads(item['control'].read_text(encoding='utf-8'))
    assert data['cancel'] is False
    assert now + 2 < data['expires_at'] <= now + 3.1


@pytest.mark.asyncio
async def test_user_stop_reaches_worker_even_if_database_access_fails(runtime):
    item = supervised_item(runtime)
    runtime.running['run'] = item
    runtime.sessions = Mock(side_effect=RuntimeError('database unavailable'))
    with pytest.raises(RuntimeError, match='database unavailable'):
        await runtime.cancel('run')
    assert json.loads(item['control'].read_text(encoding='utf-8'))['cancel'] is True


def test_schedule_is_timezone_correct_and_screen_mode_cannot_move_robot():
    wf = workflow()
    now = datetime(2026, 11, 16, 1, 0, tzinfo=timezone.utc)  # Monday 08:00 VN
    assert due_slot(wf, now) == 'patrol:20261116T0100'
    morning = workflow()
    morning.id = 'morning'
    morning.execution_config['schedules'][0]['time'] = '07:00'
    assert due_slot(morning, now.replace(hour=0)) == 'morning:20261116T0000'
    assert due_slot(morning, now) is None
    assert due_slot(wf, now.replace(hour=0)) is None
    assert due_slot(wf, now.replace(minute=1)) is None
    wf.execution_config = {'execution_mode': 'SCREEN'}
    assert due_slot(wf, now) is None
    wf.is_active = False
    assert due_slot(wf, now) is None


def test_schedule_can_end_after_midnight():
    wf = workflow()
    wf.execution_config['schedules'][0].update(time='23:30', end_time='00:15')
    start = datetime(2026, 11, 16, 16, 30, 42, tzinfo=timezone.utc)
    end = start.replace(hour=17, minute=15, second=0)
    assert due_schedule(wf, start) == ('patrol:20261116T1630', end.timestamp())
    wf.execution_config['schedules'][0]['end_time'] = '23:30'
    with pytest.raises(ValueError, match='Giờ kết thúc'):
        due_schedule(wf, start)


@pytest.mark.asyncio
async def test_adjacent_schedules_wait_for_robot_to_release_previous_run(runtime, monkeypatch):
    import app.services.workflow_runtime as module

    start = datetime(2026, 11, 16, 0, tzinfo=timezone.utc)  # 07:00 in Vietnam
    boundary = start.replace(hour=1)
    clock = boundary.replace(second=1)

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return clock.astimezone(tz) if tz else clock.replace(tzinfo=None)

    async with runtime.sessions() as db:
        repo = WorkflowRepository(db)
        first = await repo.get_by_id('patrol')
        second = workflow()
        second.id = 'next-patrol'
        second.execution_config['schedules'][0]['end_time'] = '09:00'
        db.add(second)
        first.execution_config = {**first.execution_config, 'schedules': [
            {'time': '07:00', 'end_time': '08:00', 'days': [0], 'timezone': 'Asia/Ho_Chi_Minh'},
        ]}
        await db.commit()
        slot, end = due_schedule(first, start)
        view = await runtime.enqueue(first, repo, slot=slot, schedule_end_at=end)
        outgoing = await db.get(WorkflowRun, view['id'])
        outgoing.status, outgoing.owner = 'RUNNING', runtime.owner
        outgoing.heartbeat_at = boundary.replace(tzinfo=None)
        await db.commit()

    monkeypatch.setattr(module, 'datetime', Clock)
    runtime.launch = AsyncMock()
    await runtime.tick()
    assert await runtime.list_runs('next-patrol') == []
    runtime.launch.assert_not_awaited()

    events = runtime.directory / 'scheduled.events.jsonl'
    events.write_text(json.dumps({'type': 'CANCELLED', 'message': module.SCHEDULE_END}) + '\n', encoding='utf-8')
    process = Mock()
    process.poll.return_value = 0
    runtime.running[view['id']] = dict(process=process, events=events, offset=0, terminal=None,
                                      control=runtime.directory / 'scheduled.control.json')
    await runtime.monitor(view['id'])
    clock = boundary.replace(second=2)
    await runtime.tick()

    runtime.launch.assert_awaited_once()
    incoming = runtime.launch.await_args.args[0]
    assert incoming.workflow_id == 'next-patrol'
    assert incoming.payload['schedule_end_at'] == boundary.replace(hour=2).timestamp()
    page = await runtime.run_history(before=None, limit=10)
    stopped = next(run for run in page['runs'] if run['id'] == view['id'])
    assert stopped['status'] == 'CANCELLED'
    assert stopped['error'] == module.SCHEDULE_END
    assert stopped['completed_at'] is not None


@pytest.mark.asyncio
async def test_manual_run_reserves_robot_and_cancel_releases_pending(runtime):
    first = await enqueue(runtime)
    assert first['status'] == 'PENDING'
    with pytest.raises(ValueError, match='lượt chạy khác'):
        await enqueue(runtime)
    assert (await runtime.cancel(first['id']))['status'] == 'CANCELLED'
    assert (await enqueue(runtime))['status'] == 'PENDING'


@pytest.mark.asyncio
async def test_schedule_slot_is_persistent_deduplicated_and_busy_slot_skipped(runtime, monkeypatch):
    from app.services.notification_manager import notification_manager

    notify = AsyncMock()
    monkeypatch.setattr(notification_manager, 'broadcast_notification', notify)
    first = await enqueue(runtime, 'patrol:slot1')
    assert await enqueue(runtime, 'patrol:slot1') is None
    skipped = await enqueue(runtime, 'patrol:slot2')
    assert skipped['status'] == 'SKIPPED'
    assert skipped['error'] == 'Robot đang bận tại giờ chạy.'
    assert await enqueue(runtime, 'patrol:slot2') is None
    await runtime.cancel(first['id'])
    assert await enqueue(runtime, 'patrol:slot2') is None
    assert len(await runtime.list_runs()) == 2
    async with runtime.sessions() as db:
        alerts = (await db.scalars(select(Notification))).all()
    assert [(alert.department, alert.type, alert.request_id) for alert in alerts] == [
        ('Admin', 'Warning', skipped['id']),
    ]
    assert skipped['error'] in alerts[0].description
    await asyncio.sleep(0)
    notify.assert_awaited_once()
    assert notify.await_args.kwargs['department'] == 'Admin'
    assert notify.await_args.args[0]['id'] == alerts[0].id


@pytest.mark.asyncio
async def test_second_worker_cannot_claim_a_running_run(runtime):
    run = await enqueue(runtime)
    runtime.launch = AsyncMock()
    await runtime.tick()
    runtime.launch.assert_awaited_once()
    other = WorkflowRuntime(runtime.sessions, runtime.root)
    other.launch = AsyncMock()
    await other.tick()
    other.launch.assert_not_awaited()
    cancelled = await runtime.cancel(run['id'])
    assert cancelled['status'] == 'CANCELLING'
    with pytest.raises(ValueError):
        await enqueue(runtime)  # keep reservation until worker confirms it stopped


@pytest.mark.asyncio
async def test_manual_robot_run_is_claimed_only_by_backend_that_queued_it(runtime):
    from app.services.workflow_runtime import LOCAL_PENDING

    async with runtime.sessions() as db:
        repo = WorkflowRepository(db)
        view = await runtime.enqueue(await repo.get_by_id('patrol'), repo, local_only=True)
        row = await db.get(WorkflowRun, view['id'])
        assert (row.status, row.owner) == (LOCAL_PENDING, runtime.owner)
    assert view['status'] == 'PENDING'
    assert (await runtime.current_workflows())['robot']['status'] == 'PENDING'

    other = WorkflowRuntime(runtime.sessions, runtime.root)
    other.launch = AsyncMock()
    await other.tick()
    other.launch.assert_not_awaited()
    assert (await runtime.get_run(view['id']))['status'] == 'PENDING'

    runtime.launch = AsyncMock()
    await runtime.tick()
    runtime.launch.assert_awaited_once()
    assert (await runtime.get_run(view['id']))['status'] == 'RUNNING'


@pytest.mark.asyncio
async def test_local_queue_can_be_cancelled_or_expire_and_release_robot(runtime):
    from datetime import timedelta
    from app.services.workflow_runtime import NO_LOCAL_WORKER_ERROR, PENDING_TIMEOUT_SECONDS

    async with runtime.sessions() as db:
        repo = WorkflowRepository(db)
        wf = await repo.get_by_id('patrol')
        first = await runtime.enqueue(wf, repo, local_only=True)
        assert (await runtime.cancel(first['id']))['status'] == 'CANCELLED'
        second = await runtime.enqueue(wf, repo, local_only=True)
        row = await db.get(WorkflowRun, second['id'])
        row.created_at = datetime.utcnow() - timedelta(seconds=PENDING_TIMEOUT_SECONDS + 5)
        await db.commit()
    other = WorkflowRuntime(runtime.sessions, runtime.root)
    other.launch = AsyncMock()
    await other.tick()
    other.launch.assert_not_awaited()
    assert (await runtime.get_run(second['id']))['error'] == NO_LOCAL_WORKER_ERROR
    assert (await enqueue(runtime))['status'] == 'PENDING'


@pytest.mark.asyncio
async def test_kiosk_recovers_guest_lane_from_heartbeat_without_replaying_a_stale_run(runtime, monkeypatch):
    from app.services.notification_manager import notification_manager
    from app.services.workflow_guest_hold import new_guest_state
    from app.services.workflow_runtime import SCREEN_STATUS_TTL

    broadcast = AsyncMock(side_effect=ConnectionError('socket unavailable'))
    monkeypatch.setattr(notification_manager, 'broadcast_to_department', broadcast)
    run = SimpleNamespace(id='run', robot_id='RC-001', workflow_id='patrol', name='Patrol',
                          current_step_index=0, total_steps=1, status='RUNNING')
    process = Mock()
    process.poll.return_value = None
    item = runtime.running[run.id] = dict(
        robot_id=run.robot_id, parallel={'enabled': True}, process=process, phase='MOVING',
        guest=new_guest_state(), guest_sources=['ad'],
        lanes={'screen': [{'step_id': 'ad', 'type': 'SHOW'}], 'guest': [{'type': 'GREET'}]})
    await runtime.publish_status(run, item)
    assert runtime.kiosk_run_status('RC-002') is None
    assert runtime.kiosk_run_status('RC-001') == broadcast.call_args.args[1]
    assert runtime.kiosk_run_status('RC-001')['guest_source_step_ids'] == ['ad']
    item['phase'] = 'GUEST_HOLD'
    item['guest']['hold_id'] = 'visit'
    await runtime.publish_status(run, item)
    status = runtime.kiosk_run_status('RC-001')
    assert status['guest_hold_id'] == 'visit' and status['status_seq'] == 2
    assert status['guest_steps'][0]['type'] == 'GREET'
    item['cancel_requested'] = True
    assert runtime.kiosk_run_status('RC-001') is None
    item['cancel_requested'] = False
    item['status_sent_at'] -= SCREEN_STATUS_TTL + 1
    assert runtime.kiosk_run_status('RC-001') is None


@pytest.mark.parametrize('camera_source', ['PI_CAMERA', 'PHONE_CAMERA'])
def test_camera_guest_request_requires_the_wired_active_node_of_the_matching_run(runtime, camera_source):
    from app.services.workflow_guest_hold import guest_source_step_ids, new_guest_state

    process = Mock()
    process.poll.return_value = None
    lanes = {'screen': [{'step_id': 'intro'}, {'step_id': 'ad', 'params': {'guest_link': True}}],
             'guest': [{'type': 'GREET'}, {'type': 'RECOMMEND'}]}
    item = {
        'run_id': 'actual-run', 'parallel': {'enabled': True}, 'robot_id': 'RC-001', 'process': process,
        'lanes': lanes, 'phase': 'MOVING', 'guest': new_guest_state(),
        'guest_sources': guest_source_step_ids(lanes),
    }
    runtime.running['actual-run'] = item
    runtime.refresh_control = Mock()

    def request(run_id='actual-run', step_id='ad'):
        report = WorkflowGuestReport(state='REQUEST', run_id=run_id, step_id=step_id, source=camera_source)
        return runtime.report_guest(**report.model_dump())['accepted']

    def report(step_id, sequence, source='kiosk'):
        runtime.report_screen(WorkflowScreenReport(screen_id='screen', source=source, sequence=sequence,
                                                   run_id='actual-run', step_id=step_id))

    assert guest_source_step_ids({**lanes, 'screen': [{'step_id': 'legacy'}]}) == ['legacy']
    assert not request()
    report('ad', 1, source='phone_test')
    assert not request()
    report('intro', 1)
    assert not request()
    report('ad', 2)
    assert not request(run_id='old-run')
    assert not request(step_id='intro')
    assert request()
    assert item['guest']['request_seq'] == 1
    assert item['guest']['request_source'] == camera_source
    assert item['guest']['request_step_id'] == 'ad'
    report('intro', 3)
    assert runtime.active_guest_step(item) is None
    assert not request()
    item['phase'] = 'GUEST_HOLD'
    assert not request()
    assert not runtime.report_guest('RC-001', 'DONE', 0, run_id='actual-run', source=camera_source)['accepted']
    runtime.refresh_control.assert_called_once_with(item)


@pytest.mark.asyncio
async def test_events_are_not_completed_until_worker_exits_and_success_is_correlated(runtime):
    view = await enqueue(runtime)
    async with runtime.sessions() as db:
        run = await db.get(WorkflowRun, view['id'])
        run.status, run.owner = 'RUNNING', runtime.owner
        await db.commit()
    events = runtime.directory / 'events.jsonl'
    events.write_text('{"type":"STEP_COMPLETED","step_index":0,"round_index":0}\n', encoding='utf-8')
    process = Mock()
    process.poll.return_value = None
    runtime.running[view['id']] = dict(process=process, events=events,
                                      control=runtime.directory / 'control.json', offset=0, terminal=None)
    await runtime.monitor(view['id'])
    state = (await runtime.list_runs())[0]
    assert state['completed_steps'] == 1 and state['status'] == 'RUNNING'
    with events.open('a', encoding='utf-8') as out:
        out.write('{"type":"COMPLETED","round_index":1}\n')
    process.poll.return_value = 0
    await runtime.monitor(view['id'])
    assert (await runtime.list_runs())[0]['status'] == 'COMPLETED'
    assert (await enqueue(runtime))['status'] == 'PENDING'


@pytest.mark.asyncio
async def test_guest_done_is_retryable_and_bound_to_the_executor_hold(runtime, monkeypatch):
    from app.api.v1.endpoints.workflows import report_run_guest
    from app.services.workflow_guest_hold import new_guest_state
    from app.services.notification_manager import notification_manager

    monkeypatch.setattr('app.services.workflow_runtime.workflow_runtime', runtime)
    broadcast = AsyncMock()
    monkeypatch.setattr(notification_manager, 'broadcast_to_department', broadcast)
    run_id = (await enqueue(runtime))['id']
    async with runtime.sessions() as db:
        run = await db.get(WorkflowRun, run_id)
        run.status, run.owner = 'RUNNING', runtime.owner
        await db.commit()

    events = runtime.directory / 'events.jsonl'
    control = runtime.directory / 'control.json'
    process = Mock()
    process.poll.return_value = None
    runtime.running[run_id] = dict(
        run_id=run_id, robot_id='RC-001', process=process, events=events, offset=0, terminal=None,
        control=control, guest=new_guest_state(), parallel={'enabled': True}, phase='MOVING',
    )

    async def report(state, hold_id):
        return await report_run_guest(WorkflowGuestReport(state=state, run_id=run_id, hold_id=hold_id))

    events.write_text('{"type":"GUEST_HOLD","guest_hold_id":"first"}\n', encoding='utf-8')
    await runtime.monitor(run_id)
    status = broadcast.await_args.args[1]
    assert status['guest_hold_id'] == 'first' and not status['guest_done']
    assert (await report('ENGAGED', 'first'))['accepted']
    assert json.loads(control.read_text())['guest_hold_until'] > time.time()
    first = await report('DONE', 'first')
    assert first == {'accepted': True, 'run_id': run_id, 'hold_id': 'first'}
    assert await report('DONE', 'first') == first
    assert not (await report('ENGAGED', 'first'))['accepted']
    await runtime.monitor(run_id)
    assert broadcast.await_args.args[1]['guest_done']

    # Both events can arrive between two status broadcasts, with no visible MOVING phase.
    with events.open('a', encoding='utf-8') as out:
        out.write('{"type":"GUEST_RESUME"}\n{"type":"GUEST_HOLD","guest_hold_id":"second"}\n')
    await runtime.monitor(run_id)
    next_status = broadcast.await_args.args[1]
    assert next_status['status_seq'] > status['status_seq']
    assert next_status['guest_hold_id'] == 'second' and not next_status['guest_done']
    for stale in ('first', None):
        for state in ('ENGAGED', 'DONE'):
            assert not (await report(state, stale))['accepted']
    data = json.loads(control.read_text())
    assert data['guest_hold_id'] == 'second' and not data['guest_done'] and data['guest_hold_until'] is None
    assert (await report('DONE', 'second'))['accepted']
    assert json.loads(control.read_text())['guest_done']


@pytest.mark.asyncio
@pytest.mark.parametrize('parallel', [False, True])
async def test_battery_branch_status_preempts_kiosk_and_survives_terminal_batch(runtime, monkeypatch, parallel):
    from app.services.workflow_guest_hold import new_guest_state
    from app.services.notification_manager import notification_manager

    broadcast = AsyncMock()
    monkeypatch.setattr(notification_manager, 'broadcast_to_department', broadcast)
    notify = AsyncMock()
    monkeypatch.setattr(notification_manager, 'broadcast_notification', notify)
    view = await enqueue(runtime)
    run_id = view['id']
    async with runtime.sessions() as db:
        run = await db.get(WorkflowRun, run_id)
        run.status, run.owner = 'RUNNING', runtime.owner
        await db.commit()

    events = runtime.directory / 'events.jsonl'
    process = Mock()
    process.poll.return_value = None
    runtime.running[run_id] = dict(
        process=process, events=events, offset=0, terminal=None, battery_branch=True,
        control=runtime.directory / 'control.json', guest=new_guest_state(),
        parallel={'enabled': True} if parallel else None, phase='GUEST_HOLD' if parallel else 'MOVING',
    )
    events.write_text(
        json.dumps({'type': 'EVENT_TRIGGERED', 'message': 'Pin 19% dưới 20%: bỏ dở tuyến.'}) +
        '\n{"type":"STEP_STARTED"}\n', encoding='utf-8',
    )
    if parallel:
        await runtime.monitor(run_id)
        status = broadcast.await_args.args[1]
        assert status['phase'] == 'CHARGING'
        assert status['battery_branch_triggered']

    with events.open('a', encoding='utf-8') as out:
        out.write('{"type":"STEP_COMPLETED"}\n{"type":"COMPLETED"}\n')
    process.poll.return_value = 0
    await runtime.monitor(run_id)
    status = broadcast.await_args.args[1]
    assert status['phase'] == 'DONE' and status['status'] == 'COMPLETED'
    assert status['battery_branch'] and status['battery_branch_triggered']
    assert status['parallel'] is parallel
    history = (await runtime.run_history(None, 10))['runs'][0]
    assert history['stopped_for_low_battery']
    assert 'Pin 19%' in history['error']
    async with runtime.sessions() as db:
        alerts = (await db.scalars(select(Notification))).all()
    assert [(alert.department, alert.type, alert.request_id) for alert in alerts] == [
        ('Admin', 'UrgentAlert', run_id),
    ]
    assert history['error'] in alerts[0].description
    await asyncio.sleep(0)
    notify.assert_awaited_once()
    assert notify.await_args.kwargs['department'] == 'Admin'
    assert notify.await_args.args[0]['id'] == alerts[0].id


@pytest.mark.asyncio
async def test_worker_crash_cannot_fabricate_completion(runtime):
    view = await enqueue(runtime)
    async with runtime.sessions() as db:
        run = await db.get(WorkflowRun, view['id'])
        run.status, run.owner = 'RUNNING', runtime.owner
        await db.commit()
    process = Mock()
    process.poll.return_value = 1
    runtime.running[view['id']] = dict(process=process, events=runtime.directory / 'missing',
                                      control=runtime.directory / 'control.json', offset=0, terminal=None)
    await runtime.monitor(view['id'])
    assert (await runtime.list_runs())[0]['status'] == 'FAILED'


@pytest.mark.asyncio
async def test_keepout_and_no_stop_rejected_before_reserving_robot(runtime):
    async with runtime.sessions() as db:
        db.add(Zone(id='blocked', map_id='room', name='Door', type='NO_STOP', x=1, y=2, width=2, height=2))
        await db.commit()
    with pytest.raises(ValueError, match='NO_STOP'):
        await enqueue(runtime)
    assert await runtime.list_runs() == []


@pytest.mark.asyncio
@pytest.mark.parametrize('patch', [
    {'type': 'GREET'},
    {'params': {'target_x': 1, 'target_y': 2}},
    {'params': {'map_id': 'room', 'target_x': float('nan'), 'target_y': 2}},
    {'params': {'map_id': 'room', 'target_x': 1, 'target_y': 2, 'next_step_id': 'missing'}},
])
async def test_bad_physical_steps_are_rejected(patch):
    wf = workflow()
    wf.steps[0].update(patch)
    with pytest.raises(ValueError):
        await physical_plan(wf, SimpleNamespace())


@pytest.fixture
def ready_vehicle(runtime, monkeypatch):
    from app.services.hardware.mqtt_bridge import mqtt_bridge
    maps = runtime.root / "robot/maps"
    maps.mkdir(parents=True, exist_ok=True)
    (maps / "room.yaml").write_text("image: room.pgm\nresolution: 1.0\norigin: [0,0,0]\n")
    (maps / "room.pgm").write_bytes(b"P5\n5 5\n255\n" + b"\xff" * 25)
    sensors = dict(ts=time.time(), safety=dict(motion="stop", controller="wsl"), emergency_stopped=False)
    monkeypatch.setattr(runtime, "_probe_worker_map", lambda: "room")
    monkeypatch.setattr(mqtt_bridge, "get_status", lambda **kw: dict(broker_connected=True, robot_online=True, robot_id="RC-001"))
    monkeypatch.setattr(mqtt_bridge, "get_latest_sensors", lambda **kw: sensors)
    monkeypatch.setattr(mqtt_bridge, "get_latest_hardware", lambda **kw: dict(battery={"percent": 75}, wifi={"signal_dbm": -81}))
    monkeypatch.setattr(mqtt_bridge, "get_mission_status", lambda: dict(online=True, map_sync={"controller": "wsl"}))
    return sensors


def test_power_interrupt_requires_fresh_matching_alarm_and_stays_stopped(runtime, ready_vehicle):
    item = dict(supervised_item(runtime), robot_id="RC-001")
    ready_vehicle["safety"]["undervoltage_now"] = True
    for robot, age in [("other", 0), ("RC-001", 60)]:
        ready_vehicle.update(robot_id=robot, ts=time.time()-age)
        runtime.refresh_control(item)
        assert not item["cancel_requested"]
    ready_vehicle["ts"] = time.time()
    assert any(c["key"] == "power" and c["level"] == "block" for c in runtime.vehicle_checks("RC-001"))
    runtime.refresh_control(item)
    ready_vehicle["safety"]["undervoltage_now"] = False
    runtime.refresh_control(item)
    data = json.loads(item["control"].read_text(encoding="utf-8"))
    assert data["cancel"] is True and "thiếu áp" in data["stop_reason"]


@pytest.mark.asyncio
async def test_preflight_checks_move_cell_and_claim_revalidates_zones(runtime, ready_vehicle, monkeypatch):
    spawn = Mock()
    monkeypatch.setattr("app.services.workflow_runtime.subprocess.Popen", spawn)
    async with runtime.sessions() as db:
        repo = WorkflowRepository(db)
        wf = await repo.get_by_id("patrol")
        image = runtime.root / "robot/maps/room.pgm"
        saved = image.read_bytes()
        # The MOVE target (1, 2) must be in a measured free cell.
        image.write_bytes(saved[:-25] + b"\xcd" * 25)
        assert not (await runtime.preflight(wf, repo))["ready"]
        image.write_bytes(saved)
        queued = await runtime.enqueue(wf, repo, slot="patrol:queued")
        db.add(Zone(id="new", map_id="room", type="KEEP_OUT", name="Door", x=1, y=2))
        await db.commit()
    await runtime.tick()
    result = await runtime.get_run(queued["id"])
    assert result["status"] == "FAILED" and "Door" in result["error"]
    spawn.assert_not_called()


@pytest.mark.asyncio
async def test_recover_database_checkpoint_after_worker_loss(runtime, ready_vehicle, monkeypatch):
    async with runtime.sessions() as db:
        repo = WorkflowRepository(db)
        wf = await repo.get_by_id("patrol")
        wf.steps = [*wf.steps, dict(type="WAIT", title="Đợi", step_id="b", params={"duration_sec": 14})]
        await db.commit()
        first = await runtime.enqueue(wf, repo, manual=True, local_only=True)
        row = await db.get(WorkflowRun, first["id"])
        row.status = "RUNNING"
        await db.commit()
    events = runtime.directory / (first["id"] + ".events.jsonl")
    events.write_text('{"type":"STEP_STARTED","step_index":0}\n{"type":"STEP_COMPLETED","step_index":0}\n')
    runtime.running[first["id"]] = dict(process=Mock(poll=lambda: 1), events=events,
                                        control=runtime.directory / "control.json", offset=0, terminal=None)
    await runtime.monitor(first["id"])
    assert (await runtime.get_run(first["id"]))["status"] == "FAILED"
    recovered = WorkflowRuntime(runtime.sessions, runtime.root)
    recovered._probe_worker_map = lambda: "room"
    async with recovered.sessions() as db:
        repo = WorkflowRepository(db)
        wf = await repo.get_by_id("patrol")
        check = await recovered.preflight(wf, repo)
        assert check["ready"] and check["checkpoint"]["index"] == 1
        assert check["checkpoint"]["title"] == "Đợi"
        journal = events.read_bytes()
        events.write_bytes(journal + b'{"type":"STEP_COMPLETED","step_index":1}\n')
        assert (await recovered.preflight(wf, repo))["checkpoint"] is None
        events.write_bytes(journal + b'{"type":"CANCELLED"}\n')
        assert (await recovered.preflight(wf, repo))["checkpoint"] is None
        events.write_bytes(journal + b'{"type":"STEP_STARTED"')
        assert (await recovered.preflight(wf, repo))["checkpoint"] is None
        events.write_bytes(journal)
        with pytest.raises(ValueError):
            await recovered.enqueue(wf, repo, resume_from="RUN-" + "a" * 16)
        original = wf.steps
        wf.steps = [original[0], {**original[1], "params": {"duration_sec": 20}}]
        assert (await recovered.preflight(wf, repo))["checkpoint"] is None
        wf.steps = original
        await db.commit()
        image = runtime.root / "robot/maps/room.pgm"
        saved = image.read_bytes()
        image.write_bytes(saved[:-1] + b"\x00")
        with pytest.raises(ValueError):
            await recovered.enqueue(wf, repo, resume_from=first["id"])
        image.write_bytes(saved)
        ready_vehicle["safety"]["motion"] = "forward"
        with pytest.raises(ValueError):
            await recovered.enqueue(wf, repo, resume_from=first["id"])
        ready_vehicle["safety"]["motion"] = "stop"
        second = await recovered.enqueue(wf, repo, resume_from=first["id"])
        assert second["resumed_from"] == first["id"] and second["completed_steps"] == 1
        assert second["current_step_index"] == 1 and second["status"] == "PENDING"
        with pytest.raises(ValueError):
            await recovered.enqueue(wf, repo, resume_from=first["id"])
        row = await db.get(WorkflowRun, second["id"])
        assert row.payload["checkpoint"]["index"] == 1
        row.status = "RUNNING"
        await db.commit()
        command = Mock(return_value=["worker"])
        monkeypatch.setattr(recovered, "_worker_command", command)
        monkeypatch.setattr("app.services.workflow_runtime.subprocess.Popen", Mock())
        await recovered.launch(row)
        assert command.call_args.args[0] == "--resume"
        saved_request = json.loads((runtime.directory / f"{row.id}.json").read_text(encoding="utf-8"))
        assert saved_request["resume"]["index"] == 1
        await recovered.cancel(second["id"])
        await recovered.finish(second["id"], "FAILED", "worker disconnected during stop")
        assert (await recovered.get_run(second["id"]))["status"] == "CANCELLED"
        with pytest.raises(ValueError):
            await recovered.enqueue(wf, repo, resume_from=second["id"])


def test_cursor_follows_links_rounds_and_drops_on_safety_or_cancel():
    from app.services.workflow_preflight import advance_checkpoint
    plan = dict(config=dict(repeat_mode="COUNT", repeat_count=2),
                steps=[dict(step_id="a", params={"next_step_id": "c"}), dict(step_id="b"),
                       dict(step_id="c", params={"next_step_id": "END"})])
    def event(kind, index, lap=0):
        return dict(type=kind, step_index=index, round_index=lap)
    plan = advance_checkpoint(plan, event("STEP_COMPLETED", 0))
    assert plan["checkpoint"]["index"] == 2
    plan = advance_checkpoint(plan, event("STEP_COMPLETED", 2))
    assert plan["checkpoint"]["round"] == 1 and plan["checkpoint"]["interval"]
    plan = advance_checkpoint(plan, event("ROUND_COMPLETED", 3, 1))
    assert plan["checkpoint"]["index"] == 0 and plan["checkpoint"]["interval"]
    assert advance_checkpoint(plan, event("STEP_COMPLETED", 2, 1))["checkpoint"] is None
    for kind in ("CANCELLED", "COMPLETED", "EVENT_TRIGGERED"):
        stopped = advance_checkpoint(plan, event(kind, 2))
        assert not advance_checkpoint(stopped, event("STEP_STARTED", 1))["checkpoint"]


def test_drawn_rejoin_only_after_tracking_and_inside_same_route():
    from app.services.workflow_preflight import advance_checkpoint
    plan = dict(steps=[dict(params=dict(source_route_step_id=name)) for name in ["A", "A", "B"]])
    for kind, index, expected in [("STEP_STARTED", 0, False), ("ROUTE_TRACKING", 0, True),
                                  ("STEP_COMPLETED", 0, True), ("STEP_STARTED", 1, True),
                                  ("STEP_COMPLETED", 1, False)]:
        plan = advance_checkpoint(plan, dict(type=kind, step_index=index))
        assert plan["checkpoint"]["tracking"] is expected


@pytest.mark.asyncio
async def test_api_reports_pending_instead_of_completed_and_exposes_cancel(runtime, monkeypatch, ready_vehicle):
    from fastapi import FastAPI
    from httpx import AsyncClient, ASGITransport
    from app.api.v1.endpoints.auth import require_admin
    from app.api.v1.endpoints.workflows import router, get_workflow_repository
    import app.services.workflow_runtime as module
    monkeypatch.setattr(module, 'workflow_runtime', runtime)
    async with runtime.sessions() as db:
        app = FastAPI()
        app.include_router(router, prefix='/workflows')
        app.dependency_overrides[get_workflow_repository] = lambda: WorkflowRepository(db)
        async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
            assert (await client.post('/workflows/patrol/preflight', json={})).status_code == 401
        app.dependency_overrides[require_admin] = lambda: SimpleNamespace(id='admin-1', default_dashboard='admin_portal')
        async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
            review = (await client.post('/workflows/patrol/preflight', json={})).json()
            assert review["ready"] and review["checkpoint"] is None
            assert any(c["key"] == "wifi" and c["level"] == "warning" for c in review["checks"])
            assert not await runtime.list_runs()
            assert (await client.post('/workflows/patrol/execute', json={"review_revision": "0" * 64})).status_code == 409
            ready_vehicle["ts"] -= 60
            assert not (await client.post('/workflows/patrol/preflight', json={})).json()["ready"]
            ready_vehicle["ts"] = time.time()
            ready_vehicle["emergency_stopped"] = True
            assert (await client.post('/workflows/patrol/execute', json={})).status_code == 409
            assert not await runtime.list_runs()
            ready_vehicle["emergency_stopped"] = False
            response = await client.post('/workflows/patrol/execute', json={"review_revision": review["review_revision"]})
            assert response.status_code == 200, response.text
            data = response.json()
            assert data['status'] == 'PENDING' and data['executed_steps'] == 0
            duplicate = await client.post('/workflows/patrol/execute', json={})
            assert duplicate.status_code == 409
            history = await client.get('/workflows/runs/recent')
            assert history.status_code == 200
            assert history.json()[0]['status'] == 'PENDING'
            assert (await client.put('/workflows/patrol', json={'name': 'Locked'})).status_code == 409
            assert (await client.delete('/workflows/patrol')).status_code == 409
            assert (await client.post('/workflows/patrol/stop')).status_code == 200
            assert (await runtime.get_run(data['run_id']))['status'] == 'CANCELLED'
            assert (await client.put('/workflows/patrol', json={'name': 'Editable'})).status_code == 200


@pytest.mark.asyncio
async def test_disabling_screen_workflow_waits_for_screen_to_confirm_stop(runtime, monkeypatch):
    from fastapi import FastAPI
    from httpx import AsyncClient, ASGITransport
    from app.api.v1.endpoints.auth import require_admin
    from app.api.v1.endpoints.workflows import router, get_workflow_repository
    import app.services.workflow_runtime as module

    monkeypatch.setattr(module, 'workflow_runtime', runtime)
    async with runtime.sessions() as db:
        app = FastAPI()
        app.include_router(router, prefix='/workflows')
        app.dependency_overrides[get_workflow_repository] = lambda: WorkflowRepository(db)
        app.dependency_overrides[require_admin] = lambda: {'role': 'ADMIN'}
        report = {'screen_id': 'kiosk', 'source': 'kiosk', 'workflow_id': 'patrol'}
        async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
            status_url = '/workflows/runs/screen-status'
            running = await client.post(status_url, json={**report, 'sequence': 1})
            assert not running.json()['stop_requested']
            disabled = await client.put('/workflows/patrol', json={'is_active': False})
            assert disabled.status_code == 200 and not disabled.json()['is_active']
            assert (await runtime.current_workflows())['kiosk']['status'] == 'CANCELLING'
            assert (await client.put('/workflows/patrol', json={'name': 'Locked'})).status_code == 409
            stopping = await client.post(status_url, json={**report, 'sequence': 2})
            assert stopping.json()['stop_requested']
            await client.post(status_url, json={**report, 'workflow_id': None, 'sequence': 3})
            assert (await client.put('/workflows/patrol', json={'name': 'Editable'})).status_code == 200


@pytest.mark.asyncio
async def test_screen_dispatch_is_not_written_as_successful_physical_job(runtime, monkeypatch):
    from fastapi import FastAPI
    from httpx import AsyncClient, ASGITransport
    from app.api.v1.endpoints.auth import require_admin
    from app.api.v1.endpoints.workflows import router, get_workflow_repository, notification_manager
    monkeypatch.setattr(notification_manager, 'broadcast_to_department', AsyncMock())
    async with runtime.sessions() as db:
        wf = await db.get(RobotWorkflow, 'patrol')
        wf.execution_config = {'execution_mode': 'SCREEN'}
        await db.commit()
        app = FastAPI()
        app.include_router(router, prefix='/workflows')
        app.dependency_overrides[get_workflow_repository] = lambda: WorkflowRepository(db)
        app.dependency_overrides[require_admin] = lambda: SimpleNamespace(id='admin-1', default_dashboard='admin_portal')
        async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
            response = await client.post('/workflows/patrol/execute', json={})
            assert response.json()['status'] == 'DISPATCHED'
            assert response.json()['executed_steps'] == 0
    assert await runtime.list_runs() == []


@pytest.mark.asyncio
async def test_scheduled_screen_run_is_saved_to_admin_history(runtime, monkeypatch):
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient
    from app.api.v1.endpoints.auth import require_admin
    from app.api.v1.endpoints.workflows import router
    import app.services.workflow_runtime as module

    clock = datetime(2026, 12, 8, 18, 4, 1, tzinfo=timezone.utc)

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return clock.astimezone(tz) if tz else clock.replace(tzinfo=None)

    monkeypatch.setattr(module, 'datetime', Clock)
    monkeypatch.setattr(module, 'workflow_runtime', runtime)
    async with runtime.sessions() as db:
        db.add(RobotWorkflow(
            id='screen-ads', name='Scheduled ads', is_active=True, trigger_type='SCHEDULE',
            execution_config={'execution_mode': 'SCREEN', 'schedules': [
                {'time': '01:04', 'end_time': '01:05', 'days': [2], 'timezone': 'Asia/Ho_Chi_Minh'},
            ]},
            steps=[{'step_id': 'ads', 'type': 'SHOW', 'title': 'Ads'}],
        ))
        await db.commit()

    app = FastAPI()
    app.include_router(router, prefix='/workflows')
    app.dependency_overrides[require_admin] = lambda: SimpleNamespace(id='admin-1')
    report = {'slot': 'screen-ads:20261208T1804', 'run_key': 'a' * 32}
    url = '/workflows/runs/screen-schedule'
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        assert (await client.post(url, json={**report, 'status': 'RUNNING'})).json()['accepted']
        assert (await client.post(url, json={**report, 'status': 'RUNNING'})).json()['accepted']
        assert not (await client.post(url, json={**report, 'status': 'END_SCHEDULE'})).json()['accepted']
        assert not (await client.post(url, json={**report, 'run_key': 'b' * 32, 'status': 'COMPLETED'})).json()['accepted']
        assert (await client.get('/workflows/runs/current')).json()['robot'] is None

        clock = clock.replace(minute=5, second=0)
        assert (await client.post(url, json={**report, 'status': 'END_SCHEDULE'})).json()['accepted']
        assert (await client.post(url, json={**report, 'status': 'END_SCHEDULE'})).json()['accepted']
        runs = (await client.get('/workflows/runs/history')).json()['runs']
        assert len(runs) == 1
        assert (runs[0]['execution_mode'], runs[0]['status'], runs[0]['error']) == ('SCREEN', 'CANCELLED', module.SCHEDULE_END)
        assert runs[0]['completed_at'] == '2026-12-08T18:05:00'
        assert (await client.get('/workflows/runs/recent')).json() == []


@pytest.mark.asyncio
async def test_run_history_pages_past_recent_limit_with_tied_timestamps(runtime, monkeypatch):
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient
    from app.api.v1.endpoints.auth import require_admin
    from app.api.v1.endpoints.workflows import router

    monkeypatch.setattr('app.services.workflow_runtime.workflow_runtime', runtime)
    created_at = datetime(2026, 1, 1)
    async with runtime.sessions() as db:
        for index in range(55):
            db.add(WorkflowRun(
                id=f'RUN-{index:02}', workflow_id='patrol', name='Patrol', robot_id='RC-001',
                status='FAILED', error='Navigation failed', payload={}, created_at=created_at,
            ))
        await db.commit()

    app = FastAPI()
    app.include_router(router, prefix='/workflows')
    app.dependency_overrides[require_admin] = lambda: SimpleNamespace(id='admin-1')
    url = '/workflows/runs/history'
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        first = (await client.get(url)).json()
        assert first['runs'][0]['error'] == 'Navigation failed'
        async with runtime.sessions() as db:
            db.add(WorkflowRun(
                id='RUN-new', workflow_id='patrol', name='Patrol', robot_id='RC-001',
                status='COMPLETED', payload={}, created_at=datetime(2026, 1, 2),
            ))
            await db.commit()
        second = (await client.get(url, params={'before': first['next_before']})).json()
        final = (await client.get(url, params={'before': second['next_before']})).json()

    runs = first['runs'] + second['runs'] + final['runs']
    assert [run['id'] for run in runs] == [f'RUN-{index:02}' for index in reversed(range(55))]
    assert final['next_before'] is None


def test_run_migration_is_additive_and_matches_model(tmp_path):
    import importlib.util
    from pathlib import Path
    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import inspect
    path = Path(__file__).parents[1] / 'alembic/versions/c93d28e215fa_workflow_runs.py'
    spec = importlib.util.spec_from_file_location('workflow_runs_migration', path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    engine = create_engine('sqlite://')
    with engine.begin() as connection:
        migration.op = Operations(MigrationContext.configure(connection))
        migration.upgrade()
        migration.upgrade()
        assert {c['name'] for c in inspect(connection).get_columns('workflow_runs')} == set(WorkflowRun.__table__.columns.keys())
        constraints = inspect(connection).get_unique_constraints('workflow_runs')
        assert {'active_robot_id', 'schedule_slot'} <= {c['column_names'][0] for c in constraints}
    engine.dispose()


@pytest.mark.asyncio
async def test_backend_without_navigation_does_not_claim(runtime, monkeypatch):
    # Teammates' backends share the database; only the one running Nav2 may take the run.
    monkeypatch.setenv('WORKFLOW_WORKER', '0')
    view = await enqueue(runtime)
    runtime.launch = AsyncMock()
    await runtime.tick()
    runtime.launch.assert_not_awaited()
    assert (await runtime.list_runs())[0]['status'] == 'PENDING'
    monkeypatch.setenv('WORKFLOW_WORKER', '1')
    await runtime.tick()
    runtime.launch.assert_awaited_once()
    assert (await runtime.list_runs())[0]['id'] == view['id']


@pytest.mark.asyncio
async def test_auto_worker_claims_only_with_live_localization_on_the_run_map(runtime, monkeypatch):
    monkeypatch.delenv('WORKFLOW_WORKER')
    await enqueue(runtime)
    runtime.launch = AsyncMock()
    probe = Mock(side_effect=[None, 'other_map', 'room'])
    monkeypatch.setattr(runtime, '_probe_worker_map', probe)

    for _ in range(2):
        await runtime.tick()
        runtime.launch.assert_not_awaited()
        assert (await runtime.list_runs())[0]['status'] == 'PENDING'
        runtime._worker_checked_at = float('-inf')

    await runtime.tick()
    runtime.launch.assert_awaited_once()
    assert probe.call_count == 3


@pytest.mark.asyncio
async def test_unclaimed_run_fails_with_reason_and_frees_robot(runtime, monkeypatch):
    from datetime import timedelta
    from app.services.workflow_runtime import NO_WORKER_ERROR, PENDING_TIMEOUT_SECONDS
    monkeypatch.setenv('WORKFLOW_WORKER', '0')
    view = await enqueue(runtime)
    async with runtime.sessions() as db:
        run = await db.get(WorkflowRun, view['id'])
        run.created_at = datetime.utcnow() - timedelta(seconds=PENDING_TIMEOUT_SECONDS + 5)
        await db.commit()
    await runtime.tick()
    state = (await runtime.list_runs())[0]
    assert state['status'] == 'FAILED' and state['error'] == NO_WORKER_ERROR
    await enqueue(runtime)  # reservation released: a new run can be queued


@pytest.mark.asyncio
async def test_recent_pending_run_is_kept_for_the_robot_backend(runtime, monkeypatch):
    monkeypatch.setenv('WORKFLOW_WORKER', '0')
    await enqueue(runtime)
    await runtime.tick()
    assert (await runtime.list_runs())[0]['status'] == 'PENDING'


@pytest.mark.asyncio
async def test_pi_escort_lost_ack_and_reconciliation(runtime):
    from app.services.hardware import pi_escort
    from app.api.v1.endpoints.operations.robot_hardware import EndpointMission
    from datetime import timedelta
    mid = "a" * 32
    task = EndpointMission(mission_id=mid, robot_id="RC-001", map_id="room", x=1, y=2, yaw=0)
    bridge = Mock()
    bridge.get_mission_status.return_value = dict(online=True, mission_lookup=True, session="s",
        map_sync=dict(controller="pi", stationary=True, epoch="e"))
    bridge.publish_system_command.return_value = dict(ok=True, acked=False)
    args = runtime, bridge, task, dict(map_version="v1", session="s"), SimpleNamespace(name="A"), {}
    first = await pi_escort.start(*args)
    assert first["status"] == "PENDING"
    await pi_escort.start(*args)
    bridge.publish_system_command.assert_called_once()
    status = dict(online=True, mission_lookup=True, mission_id=mid, state="RUNNING")
    await pi_escort.reconcile(runtime, bridge, task.robot_id, status)
    await pi_escort.reconcile(runtime, bridge, task.robot_id, dict(status, online=False))
    assert (await runtime.get_run(first["id"]))["status"] == "RUNNING"
    async with runtime.sessions() as db:
        run = await db.get(WorkflowRun, first["id"])
        assert run.active_robot_id == task.robot_id and run.heartbeat_at is None
        run.created_at -= timedelta(minutes=2)
        await db.commit()
    arrived = time.time() - 30
    other = dict(status, mission_id="b"*32, state="SUCCEEDED", updated=time.time())
    await pi_escort.reconcile(runtime, bridge, task.robot_id, other)
    assert (await runtime.get_run(first["id"]))["status"] == "RUNNING"
    bridge.publish_system_command.return_value = dict(acked=True, ack=dict(
        ok=True, detail="mission_lookup", mission_id=mid,
        record=dict(mission_id=mid, state="SUCCEEDED", updated=arrived)))
    for _ in range(2):
        await pi_escort.reconcile(runtime, bridge, task.robot_id, other)
    result = await runtime.get_run(first["id"])
    assert result["status"] == "COMPLETED" and len(result["events"]) == 1
    assert result["completed_at"] == datetime.utcfromtimestamp(arrived)
    assert not (await runtime.current_workflows(robot_id=task.robot_id))["robot"]


@pytest.mark.asyncio
async def test_kiosk_pi_endpoint_does_not_require_wsl(runtime, monkeypatch):
    from app.api.v1.endpoints import map_escort as api
    from app.api.v1.endpoints.operations import robot_hardware as hw
    from app.services.hardware.pi_escort import reconcile
    state = dict(online=True, mission_lookup=True, session="s", map_id="room", map_version="v1",
                 map_sync=dict(controller="pi", stationary=True, epoch="e"))
    bridge = Mock()
    bridge.get_mission_status.return_value = state
    bridge.publish_system_command.return_value = dict(acked=True, ack=dict(ok=True))
    sync = SimpleNamespace(profile="RC-001", bridge=bridge)
    monkeypatch.setattr(api, "pi_sync", sync)
    monkeypatch.setattr(hw, "pi_sync", sync)
    monkeypatch.setattr(hw, "navigation_map", lambda _: ({}, "v1"))
    monkeypatch.setattr(api, "workflow_runtime", runtime)
    monkeypatch.setattr(runtime, "localized_map", AsyncMock(side_effect=AssertionError("WSL")))
    monkeypatch.setattr(api, "validate_route_wall_clearance", Mock())
    p = SimpleNamespace(id="p", name="Room 302", floor="3", x=1., y=2., yaw=0.,
                        type="room", map_id="room")
    repo = SimpleNamespace(list_waypoints=AsyncMock(return_value=[p]), list_zones=AsyncMock(return_value=[]),
                           get_waypoint_by_id=AsyncMock(return_value=p))
    user = SimpleNamespace(id="kiosk")
    response = await api.resolve_escort(api.EscortLookup(destination=p.name), user, repo)
    token = api.EscortConfirmation(confirmation=response["confirmation"])
    run = await api.start_escort(token, user, repo)
    assert run["status"] == "RUNNING"
    assert bridge.publish_system_command.call_args.args[0] == "navigate_endpoint"
    state.update(online=False)
    assert (await api.escort_status(token, user))["awaiting_pi"]
    state.update(online=True, mission_id=run["id"][6:], state="SUCCEEDED", updated=time.time())
    await reconcile(runtime, bridge, sync.profile, state)
    assert (await api.escort_status(token, user))["status"] == "COMPLETED"
    assert (await api.start_escort(token, user, repo))["status"] == "COMPLETED"
    bridge.publish_system_command.assert_called_once()
