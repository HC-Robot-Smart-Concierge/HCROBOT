"""Workflow-first setup: save a template, then assign map parameters to its steps."""
import asyncio
from contextlib import asynccontextmanager
from copy import deepcopy
from datetime import datetime, timezone
from hashlib import sha256
import math
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from httpx import AsyncClient, ASGITransport
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from app.api.v1.endpoints import map as map_api, map_files, map_waypoints, workflows
from app.api.v1.endpoints.auth import require_admin
from app.api.v1.endpoints.workflows import router, get_workflow_repository
from app.models.map import EndpointGroup, EndpointGroupMember, SavedPhysicalMap
from app.models.workflow import RobotWaypoint, RobotWorkflow, RobotZone
from app.names import normalized_name
from app.repositories import MapRepository, get_map_repository
from app.schemas.map import ZoneSchema
from app.services import physical_route_geometry
from app.services import physical_map_storage
from app.services.hardware.ros2_map_utils import build_speed_pixels
from app.services.hardware.ros2_runtime_service import ros2_runtime_service
from app.services.workflow_runtime import due_slot
from app.services.workflow_plan import physical_plan
from app.services.zone_geometry import distance_to_polygon, zone_points
from app.schemas.workflow import WorkflowParallelConfig
from app.services.workflow_lanes import split_lanes


def test_split_keeps_both_guest_return_wires():
    steps = [
        {"step_id": "drive", "type": "FOLLOW_ROUTE", "params": {"next_step_id": "END"}},
        {"step_id": "ads", "type": "SHOW", "params": {"next_step_id": "welcome"}},
        {"step_id": "welcome", "type": "SHOW", "params": {"next_step_id": "END"}},
        {"step_id": "talk", "type": "COMMUNICATE", "params": {
            "next_step_id": "rate", "skip_feedback_next_step_id": "ads",
        }},
        {"step_id": "rate", "type": "FEEDBACK", "params": {"next_step_id": "welcome"}},
    ]
    config = WorkflowParallelConfig(enabled=True, screen_step_id="ads", guest_step_id="talk")
    talk, feedback = split_lanes(steps, config)["guest"]
    assert talk["params"]["next_step_id"] == "rate"
    assert talk["params"]["skip_feedback_next_step_id"] == "END"
    assert talk["params"]["skip_feedback_return_step_id"] == "ads"
    assert feedback["params"]["next_step_id"] == "END"
    assert feedback["params"]["return_step_id"] == "welcome"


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
    async def list_workflows(self): return list(self.items.values())
    async def get_by_id(self, key): return self.items.get(key)
    async def get_for_update(self, key): return self.items.get(key)
    async def workflow_name_exists(self, name, key):
        return any(item.id != key and normalized_name(item.name) == normalized_name(name)
                   for item in self.items.values())
    async def list_active_run_ids(self, key): return []
    async def has_active_robot_run(self): return False
    async def lock_robot_schedule(self, robot_id): pass
    async def create(self, item, autocommit=False): self.items[item.id] = item
    async def seed_defaults(self, core_workflows): raise AssertionError("seed_defaults must not be called")
    async def upgrade_steps(self, *args): return []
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
    app.dependency_overrides[require_admin] = lambda: SimpleNamespace(id='admin-1', default_dashboard='admin_portal')
    return app, repo


@pytest.mark.asyncio
async def test_workflow_names_conflict_on_create_and_rename(setup):
    app, repo = setup
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        original = {"id": "morning", "name": "Tuần tra", "is_active": False}
        assert (await client.post("/workflows", json=original)).status_code == 200
        duplicate = await client.post("/workflows", json={**original, "id": "copy", "name": "  TUA\u0302\u0300N TRA  "})
        assert duplicate.status_code == 409
        assert "đã tồn tại" in duplicate.json()["detail"]
        assert "copy" not in repo.items

        other = {"id": "evening", "name": "Tuần tra tối", "is_active": False}
        assert (await client.post("/workflows", json=other)).status_code == 200
        assert (await client.put("/workflows/evening", json={"name": "TUẦN TRA"})).status_code == 409
        assert (await client.post("/workflows", json={**other, "name": "TUẦN TRA"})).status_code == 409
        assert repo.items["evening"].name == other["name"]
        assert (await client.put("/workflows/morning", json={"name": "TUẦN TRA"})).status_code == 200


@pytest.mark.asyncio
async def test_map_save_rejects_existing_names_and_simultaneous_saves(tmp_path, monkeypatch):
    monkeypatch.setattr(map_api.settings, "SUPABASE_STORAGE_KEY", None)
    monkeypatch.setattr(map_files, "get_robot_maps_dir", lambda: str(tmp_path))
    monkeypatch.setattr(map_files, "get_static_maps_dir", lambda: str(tmp_path))
    monkeypatch.setattr(map_files, "MAPS_DIR", str(tmp_path))
    existing = tmp_path / "old_map.json"
    existing.write_text('{"name":"Sảnh tầng 1"}', encoding="utf-8")
    saved_names = []

    def save_map(raw_name):
        map_id = ros2_runtime_service.normalize_map_name(raw_name)
        yaml_path = tmp_path / f"{map_id}.yaml"
        yaml_path.write_text("original", encoding="utf-8")
        saved_names.append(map_id)
        return {"map_name": map_id, "yaml_path": str(yaml_path)}

    monkeypatch.setattr(ros2_runtime_service, "save_map", save_map)
    app = FastAPI()
    app.include_router(map_api.router, prefix="/map")
    app.dependency_overrides[require_admin] = lambda: None
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        legacy = await client.post("/map/save_map", params={"map_id": "new_map", "name": "  SẢNH TẦNG 1  "})
        assert legacy.status_code == 409
        assert not (tmp_path / "new_map.json").exists()
        assert (await client.post("/map/ros2/save", json={"name": "OLD_MAP"})).status_code == 409
        responses = await asyncio.gather(
            client.post("/map/ros2/save", json={"name": "Phòng họp A", "publish": False}),
            client.post("/map/ros2/save", json={"name": "PHÒNG HỌP A", "publish": False}),
        )
        assert sorted(response.status_code for response in responses) == [200, 409]
        assert len(saved_names) == 1
        assert (tmp_path / f"{saved_names[0]}.yaml").read_text(encoding="utf-8") == "original"


@pytest.mark.asyncio
async def test_map_save_checks_cloud_registry_before_writing(tmp_path, monkeypatch):
    monkeypatch.setattr(map_api.settings, "SUPABASE_STORAGE_KEY", "test-storage-key")
    monkeypatch.setattr(map_files, "get_robot_maps_dir", lambda: str(tmp_path))
    monkeypatch.setattr(map_files, "get_static_maps_dir", lambda: str(tmp_path))
    monkeypatch.setattr(map_files, "MAPS_DIR", str(tmp_path))
    monkeypatch.setattr(ros2_runtime_service, "save_map", lambda name: pytest.fail(f"Unexpected save: {name}"))

    @asynccontextmanager
    async def begin():
        yield SimpleNamespace(execute=AsyncMock(side_effect=[None, [("map_a", "Map A")]]))

    monkeypatch.setattr(physical_map_storage, "AsyncSessionLocal", SimpleNamespace(begin=begin))
    app = FastAPI()
    app.include_router(map_api.router, prefix="/map")
    app.dependency_overrides[require_admin] = lambda: None
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/map/ros2/save", json={"name": " MAP_A ", "publish": False})
        assert response.status_code == 409
        assert "đã tồn tại" in response.json()["detail"]
        assert not list(tmp_path.iterdir())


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
        assert blocked.status_code == 409 and 'Khu vực của robot' in blocked.json()['detail']
        assert due_slot(repo.items['template'], scheduled_time) is None

        first = await client.put('/workflows/template/steps/outbound/route', json={
            'route_id': 'route-a', 'map_id': 'map_a', 'expected_route_id': None})
        assert first.status_code == 200, first.text
        body = first.json()
        assert body['steps'][0]['params'] == {'next_step_id': 'pause', 'route_bindings': {
            'map_a': {'route_id': 'route-a', 'repeat_count': 2, 'repeat_forever': False}}}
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
        assert updated.json()['steps'][0]['params']['route_bindings']['map_a']['repeat_count'] == 4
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
        assert repo.items['template'].steps[0]['params']['route_bindings']['map_a']['route_id'] == 'route-a'


@pytest.mark.asyncio
async def test_maps_have_independent_routes_and_cannot_mix_in_one_run(setup):
    app, repo = setup
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        data = template()
        data['is_active'] = True
        data['steps'][0]['params']['route_id'] = 'route-a'  # legacy steps may omit map_id
        assert (await client.post('/workflows', json=data)).status_code == 200
        for step_id, map_id, route_id, count in [
            ('return', 'map_b', 'route-b', 1),
            ('outbound', 'map_b', 'route-b', 4),
            ('return', 'map_a', 'route-a', 1),
        ]:
            result = await client.put(f'/workflows/template/steps/{step_id}/route', json={
                'map_id': map_id, 'route_id': route_id, 'repeat_count': count, 'expected_route_id': None})
            assert result.status_code == 200, result.text
            if step_id == 'return' and map_id == 'map_b':
                for partial_map in ('map_a', 'map_b'):
                    with pytest.raises(ValueError, match=partial_map):
                        await physical_plan(repo.items['template'], repo, map_id=partial_map)
        for map_id, route_id, steps in [('map_a', 'route-a', 7), ('map_b', 'route-b', 11)]:
            plan = await physical_plan(repo.items['template'], repo, map_id=map_id)
            assert plan['map_id'] == map_id and len(plan['steps']) == steps
            assert {step['params']['source_route_id'] for step in plan['steps'] if step['type'] == 'MOVE'} == {route_id}
        with pytest.raises(ValueError, match='map_c'):
            await physical_plan(repo.items['template'], repo, map_id='map_c')

        stale = deepcopy(data['steps'])
        stale[0]['title'] = 'Renamed in Studio'
        result = await client.put('/workflows/template', json={'steps': stale})
        assert result.status_code == 200, result.text
        saved = result.json()['steps'][0]
        assert saved['title'] == 'Renamed in Studio'
        assert saved['params']['route_bindings']['map_b']['repeat_count'] == 4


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
async def test_robot_schedule_rejects_overlap_on_save_and_activation(setup):
    app, _ = setup

    def scheduled(id_, start, end=None, *, active=True, day=0, zone="Asia/Ho_Chi_Minh"):
        data = {**template(), "id": id_, "name": id_, "is_active": active}
        data["execution_config"]["schedules"] = [
            {"time": start, "end_time": end, "days": [day], "timezone": zone}
        ]
        return data

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        morning = scheduled("morning", "07:00", "08:00")
        assert (await client.post("/workflows", json=morning)).status_code == 200
        assert (await client.post("/workflows", json=morning)).status_code == 200
        assert (await client.post("/workflows", json=scheduled("after", "08:00", "09:00"))).status_code == 200

        overlap = scheduled("overlap", "00:30", "01:00", zone="UTC")
        rejected = await client.post("/workflows", json=overlap)
        assert rejected.status_code == 409
        assert "morning" in rejected.json()["detail"]
        assert (await client.post("/workflows", json={**overlap, "is_active": False})).status_code == 200
        assert (await client.put("/workflows/overlap", json={"is_active": True})).status_code == 409

        updated = await client.put("/workflows/after", json={
            "execution_config": scheduled("after", "07:59", "09:00")["execution_config"]
        })
        assert updated.status_code == 409

        overnight = scheduled("night", "23:00", "01:00", day=6, zone="UTC")
        assert (await client.post("/workflows", json=overnight)).status_code == 409
        legacy = scheduled("legacy", "12:00")
        assert (await client.post("/workflows", json=legacy)).status_code == 200
        assert (await client.post("/workflows", json=scheduled("same-start", "12:00"))).status_code == 409
        assert (await client.post("/workflows", json=scheduled("next-minute", "12:01"))).status_code == 200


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


class AsyncMapSession:
    def __init__(self, session):
        self.session = session

    def get_bind(self):
        return self.session.get_bind()

    def add(self, row):
        self.session.add(row)

    async def get(self, model, key):
        return self.session.get(model, key)

    async def execute(self, stmt):
        return self.session.execute(stmt)

    async def delete(self, row):
        self.session.delete(row)

    async def commit(self):
        self.session.commit()

    async def refresh(self, row):
        self.session.refresh(row)


@pytest.mark.asyncio
async def test_room_stop_is_saved_with_room_and_keeps_the_same_id_on_edits(tmp_path, monkeypatch):
    (tmp_path / "test-map.yaml").write_text("resolution: 0.05\norigin: [-3, -3, 0]\nimage: test-map.pgm\n")
    (tmp_path / "test-map.pgm").write_bytes(b"P5\n120 120\n255\n" + bytes([254]) * (120 * 120))
    monkeypatch.setattr(map_waypoints.ros2_runtime_service, "maps_dir", tmp_path)
    engine = create_engine("sqlite://")
    for model in (RobotWaypoint, RobotZone, EndpointGroup, EndpointGroupMember):
        model.__table__.create(engine)
    try:
        with Session(engine) as db:
            repo = MapRepository(AsyncMapSession(db))
            room = ZoneSchema(id="meeting-room", name="Phòng họp", type="ROOM", map_id="test-map",
                              width=2, height=1, yaw=35)
            result = await map_waypoints.save_zone(room, repo)
            point = result.waypoint
            assert point.name == room.name and point.map_id == room.map_id
            assert math.isclose(distance_to_polygon(point.x, point.y, zone_points(room)), 0.25)
            stored = await repo.list_waypoints(room.map_id)
            assert [saved.id for saved in stored] == [point.id]

            renamed = room.model_copy(update={"name": "Phòng họp A", "x": 0.5})
            updated = await map_waypoints.update_zone(room.id, renamed, repo)
            assert updated.waypoint.id == point.id
            assert (await repo.get_waypoint_by_id(point.id)).name == renamed.name

            blocked = room.model_copy(update={"x": 20})
            result = await map_waypoints.save_zone(blocked, repo)
            assert result.waypoint is None and "25 cm" in result.waypoint_message
            assert await repo.get_zone_by_id(room.id) is not None
            assert not await repo.list_waypoints(room.map_id)

            await repo.save_or_update_waypoint(id="manual", name=room.name, x=0, y=2, yaw=0,
                                               floor=room.floor, map_id=room.map_id)
            result = await map_waypoints.save_zone(room, repo)
            assert result.waypoint is None and "cùng tên" in result.waypoint_message
            await map_waypoints.delete_zone(room.id, repo)
            assert [saved.id for saved in await repo.list_waypoints(room.map_id)] == ["manual"]

            result = await map_waypoints.save_zone(renamed, repo)
            assert result.waypoint is not None
            await map_waypoints.delete_zone(room.id, repo)
            assert [saved.id for saved in await repo.list_waypoints(room.map_id)] == ["manual"]
    finally:
        engine.dispose()


@pytest.mark.asyncio
async def test_route_save_and_room_stop_resolve_cloud_map_yaml(setup, tmp_path, monkeypatch):
    app, wf_repo = setup
    storage_path = "maps/cloud-map/v1"
    yaml_bytes = b"image: cloud-map.pgm\nresolution: .1\norigin: [0, 0, 0]\n"
    pixels = bytearray([254] * 900)
    pixels[(29 - 4) * 30 + 5] = 0
    pgm_bytes = b"P5\n30 30\n255\n" + pixels
    cache_dir = tmp_path / "runtime" / "cloud-maps" / sha256(storage_path.encode()).hexdigest()
    cache_dir.mkdir(parents=True)
    (cache_dir / "map.yaml").write_bytes(yaml_bytes)
    (cache_dir / "cloud-map.pgm").write_bytes(pgm_bytes)
    maps_dir = tmp_path / "maps"
    maps_dir.mkdir()
    monkeypatch.setattr(ros2_runtime_service, "maps_dir", maps_dir)
    monkeypatch.setattr(ros2_runtime_service, "runtime_dir", tmp_path / "runtime")
    monkeypatch.setattr(map_waypoints.ros2_runtime_service, "maps_dir", maps_dir)
    monkeypatch.setattr(map_waypoints.ros2_runtime_service, "runtime_dir", tmp_path / "runtime")

    engine = create_engine("sqlite://")
    for model in (SavedPhysicalMap, RobotWaypoint, RobotZone, EndpointGroup, EndpointGroupMember):
        model.__table__.create(engine)
    try:
        with Session(engine) as db:
            db.add(SavedPhysicalMap(
                id="cloud-map",
                name="cloud-map",
                storage_path=storage_path,
                version=1,
                yaml_sha256=sha256(yaml_bytes).hexdigest(),
                pgm_sha256=sha256(pgm_bytes).hexdigest(),
                layout={"image_file": "cloud-map.pgm"},
                updated_at=datetime.now(timezone.utc),
            ))
            db.commit()
            session = AsyncMapSession(db)
            wf_repo.db = session
            wf_repo.list_routes_for_map = AsyncMock(return_value=[])
            map_repo = MapRepository(session)
            monkeypatch.setattr(workflows, "MapRepository", lambda _: map_repo)
            monkeypatch.setattr(physical_route_geometry, "lock_route_geometry", AsyncMock())

            def route_payload(a, b):
                points = [dict(id=str(i), name=str(i), x=x, y=y) for i, (x, y) in enumerate((a, b), 1)]
                return dict(id="cloud-route", name="Tuyến cloud", trigger_type="MANUAL", steps=[],
                            execution_config={"route": {"map_id": "cloud-map", "points": points}})

            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
                near_wall = await client.post("/workflows", json=route_payload((.7, .45), (2.3, .8)))
                assert near_wall.status_code == 422 and "15 cm" in near_wall.json()["detail"]
                saved = await client.post("/workflows", json=route_payload((.8, .45), (2.3, .8)))
                assert saved.status_code == 200, saved.text

            room = ZoneSchema(id="cloud-room", name="Phòng cloud", type="ROOM", map_id="cloud-map",
                              x=1.5, y=1.5, width=0.6, height=0.6, yaw=0)
            room_saved = await map_waypoints.save_zone(room, map_repo)
            assert room_saved.waypoint is not None
            assert room_saved.waypoint.map_id == "cloud-map"
    finally:
        engine.dispose()


@pytest.mark.asyncio
async def test_workflow_schedule_can_be_updated_and_cleared_to_manual(setup):
    app, _ = setup

    def make_wf(id_):
        data = {**template(), "id": id_, "name": id_, "trigger_type": "MANUAL", "is_active": True}
        data["execution_config"] = {
            "execution_mode": "ROBOT",
            "robot_id": "RC-001",
            "repeat_mode": "COUNT",
            "repeat_count": 1,
            "interval_seconds": 0,
            "schedules": [],
        }
        return data

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.post("/workflows", json=make_wf("wf-main"))).status_code == 200
        assert (await client.post("/workflows", json=make_wf("wf-other"))).status_code == 200

        scheduled_cfg = {
            **make_wf("wf-main")["execution_config"],
            "schedules": [{
                "time": "08:30",
                "end_time": "09:00",
                "days": [0, 2],
                "timezone": "Asia/Ho_Chi_Minh",
                "enabled": True,
            }],
        }
        enable_schedule = await client.put("/workflows/wf-main", json={
            "trigger_type": "SCHEDULE",
            "is_active": True,
            "execution_config": scheduled_cfg,
        })
        assert enable_schedule.status_code == 200, enable_schedule.text
        assert enable_schedule.json()["trigger_type"] == "SCHEDULE"
        assert len(enable_schedule.json()["execution_config"]["schedules"]) == 1

        conflict = await client.put("/workflows/wf-other", json={
            "trigger_type": "SCHEDULE",
            "is_active": True,
            "execution_config": scheduled_cfg,
        })
        assert conflict.status_code == 409

        cleared = await client.put("/workflows/wf-main", json={
            "trigger_type": "MANUAL",
            "is_active": True,
            "execution_config": {**scheduled_cfg, "schedules": []},
        })
        assert cleared.status_code == 200, cleared.text
        assert cleared.json()["trigger_type"] == "MANUAL"
        assert cleared.json()["execution_config"]["schedules"] == []

        free_now = await client.put("/workflows/wf-other", json={
            "trigger_type": "SCHEDULE",
            "is_active": True,
            "execution_config": scheduled_cfg,
        })
        assert free_now.status_code == 200, free_now.text


@pytest.mark.asyncio
async def test_list_workflows_does_not_reseed_stock_workflows(setup, monkeypatch):
    app, repo = setup
    monkeypatch.setattr(workflows, "_workflows_seeded", False)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        res = await client.get("/workflows")
        assert res.status_code == 200
        ids = {item["id"] for item in res.json()}
        assert not any(wf_id.startswith("wf-0") or wf_id == "wf-10-low-battery" for wf_id in ids)


@pytest.mark.asyncio
async def test_map_waypoints_write_routes_require_admin_and_reads_resolve_lobby(monkeypatch):
    app = FastAPI()
    app.include_router(map_waypoints.router)
    fake_repo = SimpleNamespace(
        list_waypoints=AsyncMock(return_value=[]),
        list_zones=AsyncMock(return_value=[]),
    )
    app.dependency_overrides[get_map_repository] = lambda: fake_repo
    monkeypatch.setattr(map_waypoints, "ensure_default_zones", AsyncMock())
    monkeypatch.setattr(map_waypoints, "ensure_new_lobby_layout", AsyncMock())
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.get("/waypoints")).status_code == 200
        assert (await client.get("/zones")).status_code == 200
        for path, body in (
            ("/waypoints", {"id": "wp1", "name": "A", "x": 0, "y": 0}),
            ("/zones", {"id": "z1", "name": "Z", "x": 0, "y": 0, "width": 1, "height": 1}),
        ):
            assert (await client.get(path, params={"map_id": map_waypoints.NEW_LOBBY_MAP_ID})).status_code == 200
            assert (await client.post(path, json=body)).status_code == 401
            item = f"{path}/{body['id']}"
            assert (await client.put(item, json=body)).status_code == 401
            assert (await client.delete(item)).status_code == 401
        assert map_waypoints.ensure_new_lobby_layout.await_count == 2
