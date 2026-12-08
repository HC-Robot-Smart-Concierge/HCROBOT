"""Exercise real SQL constraints and runtime transitions without starting ROS."""
from datetime import datetime, timezone
import asyncio
import json
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from pathlib import Path

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.models.workflow import RobotWorkflow
from app.models.workflow_run import WorkflowRun
from app.models.map import Zone
from app.repositories.workflow_repository import WorkflowRepository
from app.schemas.workflow import WorkflowScreenReport
from app.services.workflow_runtime import WorkflowRuntime, due_slot, atomic_json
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
    async def get(self, model, key): return self.session.get(model, key)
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
    for model in (RobotWorkflow, WorkflowRun, Zone):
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
        'run_id': queued['id'],
        'workflow_id': 'patrol', 'workflow_name': 'Patrol', 'status': 'PENDING',
        'step_index': None, 'step_title': None, 'step_id': None,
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
        'map_id': map_id, 'point_index': 0,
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


def test_database_ownership_timeout_cannot_keep_renewing_motion_forever(runtime):
    item = supervised_item(runtime)
    item['db_confirmed_at'] = time.monotonic() - 21
    runtime.refresh_control(item)
    data = json.loads(item['control'].read_text(encoding='utf-8'))
    assert data['cancel'] is True
    assert data['expires_at'] <= time.time()
    assert 'quyền quản lý' in data['stop_reason']


def test_control_deadline_stops_before_database_can_reassign_a_stale_run(runtime):
    item = supervised_item(runtime)
    item['db_confirmed_at'] = time.monotonic() - 17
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
    assert due_slot(wf, now.replace(minute=1)) is None
    wf.execution_config = {'execution_mode': 'SCREEN'}
    assert due_slot(wf, now) is None
    wf.is_active = False
    assert due_slot(wf, now) is None


@pytest.mark.asyncio
async def test_manual_run_reserves_robot_and_cancel_releases_pending(runtime):
    first = await enqueue(runtime)
    assert first['status'] == 'PENDING'
    with pytest.raises(ValueError, match='lượt chạy khác'):
        await enqueue(runtime)
    assert (await runtime.cancel(first['id']))['status'] == 'CANCELLED'
    assert (await enqueue(runtime))['status'] == 'PENDING'


@pytest.mark.asyncio
async def test_schedule_slot_is_persistent_deduplicated_and_busy_slot_skipped(runtime):
    first = await enqueue(runtime, 'patrol:slot1')
    assert await enqueue(runtime, 'patrol:slot1') is None
    skipped = await enqueue(runtime, 'patrol:slot2')
    assert skipped['status'] == 'SKIPPED'
    await runtime.cancel(first['id'])
    assert await enqueue(runtime, 'patrol:slot2') is None
    assert len(await runtime.list_runs()) == 2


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


def test_camera_guest_request_requires_the_wired_active_node_of_the_matching_run(runtime):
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
        return runtime.report_guest('RC-001', 'REQUEST', 0, run_id=run_id,
                                    step_id=step_id, source='PI_CAMERA')['accepted']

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
    assert item['guest']['request_source'] == 'PI_CAMERA'
    assert item['guest']['request_step_id'] == 'ad'
    report('intro', 3)
    assert runtime.active_guest_step(item) is None
    assert not request()
    item['phase'] = 'GUEST_HOLD'
    assert not request()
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
@pytest.mark.parametrize('parallel', [False, True])
async def test_battery_branch_status_preempts_kiosk_and_survives_terminal_batch(runtime, monkeypatch, parallel):
    from app.services.workflow_guest_hold import new_guest_state
    from app.services.notification_manager import notification_manager

    broadcast = AsyncMock()
    monkeypatch.setattr(notification_manager, 'broadcast_to_department', broadcast)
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
    events.write_text('{"type":"EVENT_TRIGGERED"}\n{"type":"STEP_STARTED"}\n', encoding='utf-8')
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


@pytest.mark.asyncio
async def test_api_reports_pending_instead_of_completed_and_exposes_cancel(runtime, monkeypatch):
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
        app.dependency_overrides[require_admin] = lambda: SimpleNamespace(id='admin-1', default_dashboard='admin_portal')
        async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
            response = await client.post('/workflows/patrol/execute', json={})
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
