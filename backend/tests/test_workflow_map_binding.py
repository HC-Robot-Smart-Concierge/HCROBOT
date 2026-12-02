"""Workflow-first setup: save a template, then assign map parameters to its steps."""
from copy import deepcopy
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from httpx import AsyncClient, ASGITransport
from app.api.v1.endpoints import map_waypoints, workflows
from app.api.v1.endpoints.workflows import router, get_workflow_repository
from app.models.workflow import RobotWorkflow
from app.repositories import get_map_repository
from app.services import physical_route_geometry
from app.services.hardware.ros2_map_utils import build_speed_pixels
from app.services.hardware.ros2_runtime_service import ros2_runtime_service
from app.services.workflow_runtime import due_slot


def test_speed_mask_covers_legacy_zones_and_keeps_strictest_limit():
    area = {'x': 1.5, 'y': 1.5, 'width': 1.0, 'height': 1.0}
    grid = (3, 3, 1, 0, 0)
    zones = [
        {**area, 'type': 'SLOW_SPEED', 'speed_limit': .129},
        {**area, 'type': 'SPEED_ZONE', 'speed_limit': .24},
        {**area, 'type': 'SPEED_ZONE', 'speed_limit': float('nan')},
    ]
    pixels, count = build_speed_pixels(zones, grid, margin_m=0)
    assert count == 2
    assert list(pixels) == [0, 0, 0, 0, 12, 0, 0, 0, 0]


class MemoryRepository:
    def __init__(self): self.items = {}
    async def get_by_id(self, key): return self.items.get(key)
    async def get_for_update(self, key): return self.items.get(key)
    async def create(self, item, autocommit=False): self.items[item.id] = item
    async def commit(self): pass
    async def refresh(self, item): pass


def route(key, map_id):
    return RobotWorkflow(id=key, name=key, is_active=True, trigger_type='MANUAL', steps=[],
                         execution_config={'route': {'map_id': map_id, 'points': [
                             {'id': 'a', 'name': 'Start', 'x': 0, 'y': 0},
                             {'id': 'b', 'name': 'End', 'x': 1, 'y': 1},
                         ]}})


def template():
    return {'id': 'template', 'name': 'Morning patrol', 'description': 'Keep this description',
            'is_active': False, 'trigger_type': 'SCHEDULE',
            'execution_config': {'execution_mode': 'ROBOT', 'repeat_count': 3, 'interval_seconds': 10,
                                 'schedules': [{'time': '08:00', 'days': [0, 2]}]},
            'steps': [
                {'step_id': 'outbound', 'type': 'FOLLOW_ROUTE', 'title': 'Outbound',
                 'params': {'repeat_count': 2, 'next_step_id': 'pause'}},
                {'step_id': 'pause', 'type': 'WAIT', 'title': 'Wait', 'params': {'duration_sec': 12}},
                {'step_id': 'return', 'type': 'FOLLOW_ROUTE', 'title': 'Return', 'params': {'repeat_count': 1}},
            ]}


@pytest.fixture
def setup():
    repo = MemoryRepository()
    repo.items.update({'route-a': route('route-a', 'map_a'), 'route-b': route('route-b', 'map_b')})
    app = FastAPI()
    app.include_router(router, prefix='/workflows')
    app.dependency_overrides[get_workflow_repository] = lambda: repo
    return app, repo


@pytest.mark.asyncio
async def test_enable_before_binding_routes_and_wait_to_run(setup):
    app, repo = setup
    scheduled_time = datetime(2026, 11, 16, 1, tzinfo=timezone.utc)
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        saved = await client.post('/workflows', json=template())
        assert saved.status_code == 200, saved.text
        assert saved.json()['is_active'] is False
        assert saved.json()['steps'][0]['params'].get('route_id') is None
        enabled = await client.put('/workflows/template', json={'is_active': True})
        assert enabled.status_code == 200 and enabled.json()['is_active'] is True
        blocked = await client.post('/workflows/template/execute', json={})
        assert blocked.status_code == 409 and 'Physical Map' in blocked.json()['detail']
        assert due_slot(repo.items['template'], scheduled_time) is None

        first = await client.put('/workflows/template/steps/outbound/route', json={
            'route_id': 'route-a', 'map_id': 'map_a', 'expected_route_id': None})
        assert first.status_code == 200, first.text
        body = first.json()
        assert body['steps'][0]['params'] == {'repeat_count': 2, 'next_step_id': 'pause',
                                              'route_id': 'route-a', 'map_id': 'map_a'}
        assert body['steps'][1] == template()['steps'][1]
        assert body['steps'][2] == template()['steps'][2]
        assert body['execution_config']['repeat_count'] == 3
        assert body['execution_config']['schedules'][0]['days'] == [0, 2]
        assert body['description'] == 'Keep this description'
        assert body['is_active'] is True
        assert (await client.post('/workflows/template/execute', json={})).status_code == 409
        assert due_slot(repo.items['template'], scheduled_time) is None

        binding = {'route_id': 'route-a', 'map_id': 'map_a', 'expected_route_id': 'route-a'}
        for invalid_count in (0, 101, '4'):
            invalid = await client.put('/workflows/template/steps/outbound/route',
                                       json={**binding, 'repeat_count': invalid_count})
            assert invalid.status_code == 422
        updated = await client.put('/workflows/template/steps/outbound/route',
                                   json={**binding, 'repeat_count': 4})
        assert updated.status_code == 200, updated.text
        assert updated.json()['steps'][0]['params']['repeat_count'] == 4
        assert updated.json()['execution_config']['repeat_count'] == 3

        second = await client.put('/workflows/template/steps/return/route', json={
            'route_id': 'route-a', 'map_id': 'map_a', 'expected_route_id': None})
        assert second.status_code == 200, second.text
        assert second.json()['is_active'] is True
        assert due_slot(repo.items['template'], scheduled_time) == 'template:20261116T0100'


@pytest.mark.asyncio
async def test_binding_rejects_wrong_map_wrong_step_and_stale_assignment(setup):
    app, repo = setup
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        await client.post('/workflows', json=template())
        for step_id, data in [
            ('outbound', {'route_id': 'route-a', 'map_id': 'map_b'}),
            ('pause', {'route_id': 'route-a', 'map_id': 'map_a'}),
            ('missing', {'route_id': 'route-a', 'map_id': 'map_a'}),
        ]:
            assert (await client.put(f'/workflows/template/steps/{step_id}/route', json=data)).status_code == 422
        data = {'route_id': 'route-a', 'map_id': 'map_a', 'expected_route_id': None}
        assert (await client.put('/workflows/template/steps/outbound/route', json=data)).status_code == 200
        assert (await client.put('/workflows/template/steps/outbound/route', json=data)).status_code == 409
        assert repo.items['template'].steps[0]['params']['route_id'] == 'route-a'


@pytest.mark.asyncio
async def test_complete_physical_workflow_cannot_span_two_maps(setup):
    app, repo = setup
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        await client.post('/workflows', json=template())
        await client.put('/workflows/template/steps/outbound/route', json={'route_id': 'route-a', 'map_id': 'map_a'})
        before = deepcopy(repo.items['template'].steps)
        response = await client.put('/workflows/template/steps/return/route', json={'route_id': 'route-b', 'map_id': 'map_b'})
        assert response.status_code == 422
        assert repo.items['template'].steps == before


@pytest.mark.asyncio
async def test_active_template_can_be_created_while_waiting_for_routes(setup):
    app, _ = setup
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        saved = await client.post('/workflows', json={**template(), 'is_active': True})
        assert saved.status_code == 200 and saved.json()['is_active'] is True


@pytest.mark.asyncio
async def test_disabled_schedule_can_be_drafted_without_slots(setup):
    app, repo = setup
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        data = template()
        data['execution_config']['schedules'] = []
        assert (await client.post('/workflows', json=data)).status_code == 200
        assert (await client.put('/workflows/template', json={'is_active': True})).status_code == 422


@pytest.mark.asyncio
async def test_route_and_keepout_saves_reject_conflicts_in_both_directions(setup, tmp_path, monkeypatch):
    app, repo = setup
    repo.db = object()
    repo.list_routes_for_map = AsyncMock(side_effect=lambda name: [item for item in repo.items.values()
        if ((item.execution_config or {}).get('route') or {}).get('map_id') == name])
    zone = dict(id='wall', name='Khu kỹ thuật', type='KEEP_OUT', map_id='lab',
                x=1.5, y=1.5, width=.4, height=.4)
    zones = [SimpleNamespace(**zone)]
    map_repo = SimpleNamespace(db=repo.db, list_zones=AsyncMock(return_value=zones),
                               list_waypoints=AsyncMock(return_value=[]), get_zone_by_id=AsyncMock(return_value=None),
                               save_or_update_zone=AsyncMock())
    lock = AsyncMock()
    monkeypatch.setattr(physical_route_geometry, 'lock_route_geometry', lock)
    monkeypatch.setattr(map_waypoints, 'lock_route_geometry', lock)
    monkeypatch.setattr(map_waypoints, 'WorkflowRepository', lambda _: repo)
    monkeypatch.setattr(workflows, 'MapRepository', lambda _: map_repo)
    monkeypatch.setattr(ros2_runtime_service, 'maps_dir', tmp_path)
    (tmp_path / 'lab.yaml').write_text('image: lab.pgm\nresolution: .1\norigin: [0, 0, 0]\n')
    pixels = bytearray([254] * 900)
    pixels[(29 - 4) * 30 + 5] = 0  # occupied cell at x=0.5..0.6, y=0.4..0.5
    (tmp_path / 'lab.pgm').write_bytes(b'P5\n30 30\n255\n' + pixels)
    app.include_router(map_waypoints.router, prefix='/map')
    app.dependency_overrides[get_map_repository] = lambda: map_repo

    def payload(a, b):
        points = [dict(id=str(i), name=str(i), x=x, y=y) for i, (x, y) in enumerate((a, b), 1)]
        return dict(id='my-route', name='Tuyến kiểm tra', trigger_type='MANUAL', steps=[],
                    execution_config={'route': {'map_id': 'lab', 'points': points}})

    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        near_wall = await client.post('/workflows', json=payload((.7, .45), (2.3, .8)))
        assert near_wall.status_code == 422 and '15 cm' in near_wall.json()['detail']
        acceptable = await client.post('/workflows', json=payload((.8, .45), (2.3, .8)))
        assert acceptable.status_code == 200, acceptable.text
        inside = await client.post('/workflows', json=payload((1.5, 1.5), (2.3, 1.5)))
        assert inside.status_code == 422 and 'điểm 1' in inside.json()['detail']
        crossing = await client.post('/workflows', json=payload((.7, 1.5), (2.3, 1.5)))
        assert crossing.status_code == 422 and 'chặng 1–2' in crossing.json()['detail']
        zones.clear()
        saved = await client.post('/workflows', json=payload((.7, 1.5), (2.3, 1.5)))
        assert saved.status_code == 200, saved.text
        cover_point = await client.post('/map/zones', json={**zone, 'x': .7})
        assert cover_point.status_code == 409 and 'điểm 1' in cover_point.json()['detail']
        cover_leg = await client.post('/map/zones', json=zone)
        assert cover_leg.status_code == 409 and 'chặng 1–2' in cover_leg.json()['detail']
        map_repo.save_or_update_zone.assert_not_awaited()
