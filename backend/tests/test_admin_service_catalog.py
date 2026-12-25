from types import SimpleNamespace
from uuid import uuid4
import re

import chromadb
from chromadb.api.types import EmbeddingFunction
from chromadb.config import Settings
import numpy
import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.api.v1.endpoints.auth import get_current_user, router as auth_router
from app.api.v1.endpoints.operations import router as operations_router
from app.api.v1.endpoints.operations.admin_service_catalog import CATALOGS, guest_catalog_router, router
from app.api.v1.endpoints.operations import catalog_requests
from app.core.database import Base, get_db
from app.models.catalog_change_request import CatalogChangeRequest
from app.models.department import Department
from app.models.menu import FoodItem, Menu, MenuItem
from app.models.maintenance import MaintenanceCatalogItem
from app.models.service_type import ServiceType
from app.repositories import get_staff_repository
from app.services.cache import knowledge_revision
from app.services.guest_service_options import seed_guest_service_options
from app.services.rag import chroma, obsidian_service, service_catalog_index


class CatalogTestEmbedding(EmbeddingFunction):
    @staticmethod
    def name():
        return "catalog-test"

    def __call__(self, input):
        words = ("fresh", "towels", "new", "luggage", "service", "name")
        return [
            numpy.array([1.0, *(float(word in set(re.findall(r"\w+", value.lower()))) for word in words)],
                        dtype=numpy.float32)
            for value in input
        ]


class CatalogTestSession:
    def __init__(self, session):
        self.session = session

    async def scalars(self, stmt):
        return self.session.scalars(stmt)

    async def execute(self, stmt):
        return self.session.execute(stmt)

    async def scalar(self, stmt):
        return self.session.scalar(stmt)

    async def get(self, model, key):
        return self.session.get(model, key)

    def add(self, item):
        self.session.add(item)

    async def flush(self):
        self.session.flush()

    async def delete(self, item):
        self.session.delete(item)

    async def commit(self):
        self.session.commit()

    async def rollback(self):
        self.session.rollback()

    def get_bind(self):
        return self.session.get_bind()


@pytest.mark.asyncio
async def test_published_catalog_drives_voice_touch_and_checkout():
    from fastapi import HTTPException
    from app.api.v1.endpoints.operations.admin_service_catalog import list_guest_catalog_options
    from app.api.v1.endpoints.operations.room_service_helpers import verified_order_lines
    from app.models.room_service import RoomServiceCatalogItem
    from app.schemas.operations_services import RoomServiceOrderCreate
    from app.services.ai.catalog_match import resolve_catalog_request

    engine = create_engine("sqlite://")
    tables = [Department.__table__, CatalogChangeRequest.__table__,
              *dict.fromkeys(model.__table__ for model, _, _ in CATALOGS.values())]
    Base.metadata.create_all(engine, tables=tables)
    with Session(engine) as session:
        db = CatalogTestSession(session)
        dish = FoodItem(id="dish", name="Mây hồng")
        menu = Menu(id="menu", name="Buổi sáng")
        offer = MenuItem(id="offer", menu=menu, food_item=dish, price=62000, name="Old name")
        amenity = RoomServiceCatalogItem(id="svc", name="Tinh cầu", category="new", price=7000)
        session.add_all([offer, amenity])
        session.commit()

        assert (await list_guest_catalog_options("dining", db))[0]["name"] == "Mây hồng"
        dish.name = "Mây bạc"
        session.commit()
        assert (await list_guest_catalog_options("dining", db))[0]["name"] == "Mây bạc"
        assert (await list_guest_catalog_options("room-service", db))[0]["category"] == "new"
        assert await resolve_catalog_request(db, "Cho tôi Mây hồng") is None
        assert await resolve_catalog_request(db, "Cho tôi hỏi Mây bạc giá bao nhiêu?") is None
        assert (await resolve_catalog_request(db, "Tôi không muốn gọi Mây bạc"))["reason"] == "negative"
        match = await resolve_catalog_request(db, "Cho phong 301 hai ly may bac")
        assert match["catalog"] == "dining"
        assert match["lines"] == [{"menu_item_id": "offer", "food_item_id": "dish",
                                   "price": 62000, "name": "Mây bạc", "qty": 2}]
        order = RoomServiceOrderCreate(room_number="301", items=match["lines"])
        assert (await verified_order_lines(order, db))["offer"].price == 62000
        service = await resolve_catalog_request(db, "Cho tôi 3 Tinh cầu")
        assert service["catalog"] == "room-service"
        assert service["lines"] == [{"room_service_item_id": "svc", "name": "Tinh cầu", "qty": 3, "price": 7000}]
        with pytest.raises(HTTPException) as wrong_department:
            await verified_order_lines(RoomServiceOrderCreate(room_number="301", items=service["lines"]), db)
        assert wrong_department.value.status_code == 409
        assert (await resolve_catalog_request(db, "Mang Mây bạc và Tinh cầu"))["reason"] == "departments"

        offer.price = 81000
        session.commit()
        with pytest.raises(HTTPException) as price_changed:
            await verified_order_lines(order, db)
        assert price_changed.value.detail == {"code": "catalog_changed"}
        offer.price = 62000
        for row, field in [(menu, "is_active"), (dish, "is_available"), (offer, "is_available")]:
            setattr(row, field, False)
            session.commit()
            assert not await list_guest_catalog_options("dining", db)
            assert (await resolve_catalog_request(db, "Cho tôi mây bạc"))["reason"] == "unavailable"
            with pytest.raises(HTTPException):
                await verified_order_lines(order, db)
            setattr(row, field, True)
        amenity.name = dish.name
        session.commit()
        assert (await resolve_catalog_request(db, "Cho tôi Mây bạc"))["reason"] == "departments"
        amenity.is_available = False
        session.add(MenuItem(id="night", menu=Menu(id="late", name="Buổi tối"), food_item=dish, price=91000))
        session.commit()
        assert not await list_guest_catalog_options("room-service", db)
        choice = await resolve_catalog_request(db, "Cho tôi Mây bạc")
        assert choice["reason"] == "choose"
        bare_selected = await resolve_catalog_request(db, "Mây bạc Buổi tối", previous_choice=choice)
        assert bare_selected["lines"][0]["menu_item_id"] == "night"
        selected = await resolve_catalog_request(db, "Cho tôi Mây bạc trong thực đơn buổi tối")
        assert selected["lines"][0]["menu_item_id"] == "night"
        session.add(CatalogChangeRequest(department_id="DEP-KITCHEN", requester_id="STAFF", requester_name="Staff",
                                        catalog="dishes", operation="delete", target_id=dish.id,
                                        target_name=dish.name, reason="removed", status="approved"))
        session.commit()
        assert not await list_guest_catalog_options("dining", db)
        assert (await resolve_catalog_request(db, "Cho tôi Mây bạc"))["reason"] == "unavailable"
    engine.dispose()


@pytest.mark.asyncio
async def test_service_names_across_departments_use_the_current_catalog():
    from app.models.guest_service_option import GuestServiceOption
    from app.services.ai.catalog_match import resolve_catalog_request

    engine = create_engine("sqlite://")
    tables = [Department.__table__, CatalogChangeRequest.__table__,
              *dict.fromkeys(model.__table__ for model, _, _ in CATALOGS.values())]
    Base.metadata.create_all(engine, tables=tables)
    with Session(engine) as session:
        db = CatalogTestSession(session)
        session.add(MaintenanceCatalogItem(id="M1", name_vi="Quạt ồn", name_en="Noisy fan"))
        session.commit()
        assert (await resolve_catalog_request(db, "Tôi cần sửa quạt ồn"))["id"] == "M1"
        for catalog, action in [("reception", "reception"), ("bell", "bellman"), ("taxi", "taxi")]:
            row = GuestServiceOption(id=f"{catalog}:custom", catalog=catalog, category="new", code="custom",
                                     name_vi="Sao chổi", name_en="Custom option")
            session.add(row)
            session.commit()
            for prompt in ("Tôi muốn đặt Sao chổi", "I need Custom option"):
                result = await resolve_catalog_request(db, prompt)
                assert result["action"] == action and result["code"] == "custom"
            row.is_active = False
            session.commit()
            assert (await resolve_catalog_request(db, "Tôi muốn đặt Sao chổi"))["reason"] == "unavailable"
    engine.dispose()


def test_merging_tickets_preserves_menu_ids_and_price_changes():
    from app.api.v1.endpoints.operations.room_service_helpers import _merge_ticket_items

    earlier = dict(menu_item_id="A", name="Mây bạc", qty=2, unit_price=50000, subtotal=100000)
    newer = {**earlier, "unit_price": 60000, "subtotal": 120000}
    merged = _merge_ticket_items([earlier], [earlier, newer, {**earlier, "menu_item_id": "B"}])
    assert len(merged) == 3
    assert [record["subtotal"] for record in merged] == [200000, 120000, 100000]


@pytest.mark.asyncio
async def test_department_staff_submit_changes_and_only_admin_can_publish(monkeypatch):
    engine = create_engine("sqlite://")
    tables = [Department.__table__, CatalogChangeRequest.__table__,
              *dict.fromkeys(model.__table__ for model, _, _ in CATALOGS.values())]
    Base.metadata.create_all(engine, tables=tables)
    with Session(engine) as session:
        session.add_all([
            MaintenanceCatalogItem(id="MNT-1", name_vi="Quạt ồn", name_en="Noisy fan"),
            MaintenanceCatalogItem(id="MNT-2", name_vi="Đèn hỏng", name_en="Broken lamp"),
            FoodItem(id="FOOD-1", name="Tea"),
        ])
        session.commit()

    syncs = []
    notifications = []

    async def sync(db):
        syncs.append(True)
        return True

    async def notify(db, **notification):
        notifications.append(notification)

    monkeypatch.setattr(catalog_requests, "refresh_service_knowledge", sync)
    monkeypatch.setattr(catalog_requests, "create_department_notification", notify)
    users = {
        "maintenance": SimpleNamespace(
            id="MNT-USER", full_name="Maintenance", department_id="DEP-MAINTENANCE", default_dashboard="maintenance",
        ),
        "kitchen": SimpleNamespace(id="KIT-USER", department_id="DEP-KITCHEN", default_dashboard="kitchen"),
        "admin": SimpleNamespace(id="ADMIN", department_id="DEP-ADMIN", default_dashboard="admin_portal"),
    }
    user = users["maintenance"]
    app = FastAPI()
    app.include_router(operations_router)
    app.include_router(auth_router, prefix="/auth")
    app.dependency_overrides[get_current_user] = lambda: user

    class StaffProfileRepository:
        async def get_by_id(self, account_id):
            assert account_id == user.id
            return SimpleNamespace(role="Maintenance", department="Maintenance")

    app.dependency_overrides[get_staff_repository] = StaffProfileRepository

    async def database():
        with Session(engine, expire_on_commit=False) as session:
            yield CatalogTestSession(session)

    app.dependency_overrides[get_db] = database
    staff = "/staff/service-catalog"
    admin = "/admin/service-catalog"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get(staff)
        assert set(response.json()) == {"maintenance", "types"}
        row, spare = response.json()["maintenance"]["rows"]
        change = {"catalog": "maintenance", "operation": "edit", "target_id": row["id"],
                  "revision": row["updated_at"], "fields": {"name_en": "Fan vibration"}, "reason": "More specific"}

        assert (await client.get(f"{admin}/requests")).status_code == 403
        assert (await client.patch("/auth/profile", json={"role": "Admin"})).status_code == 403
        assert (await client.patch("/accounts/MNT-USER", json={"role": "Admin"})).status_code == 403
        assert (await client.put("/maintenance/catalog/MNT-1", json={"name_en": "Bypass"})).status_code == 403
        assert (await client.post("/restaurant/food-items", json={"name": "Bypass"})).status_code == 403
        assert (await client.post(f"{staff}/requests", json={**change, "catalog": "dishes"})).status_code == 403
        saved = await client.post(f"{staff}/requests", json=change)
        assert saved.status_code == 201
        edit_ticket = saved.json()["id"]
        assert saved.json()["status"] == "pending"
        assert notifications[0]["department"] == "Admin"
        assert not syncs
        assert (await client.get(staff)).json()["maintenance"]["rows"][0]["name_en"] == "Noisy fan"

        user = users["kitchen"]
        assert (await client.get(f"{staff}/requests")).json() == []
        assert (await client.patch(f"{staff}/maintenance/MNT-1/status", json={
            "active": False, "revision": row["updated_at"],
        })).status_code == 403

        user = users["admin"]
        assert (await client.get(f"{admin}/requests")).json()[0]["id"] == edit_ticket
        publish = lambda ticket: client.post(f"{admin}/requests/{ticket}/review", json={"decision": "approved"})
        assert (await publish(edit_ticket)).json()["status"] == "approved"
        assert (await publish(edit_ticket)).status_code == 409
        assert len(syncs) == 1
        assert (await client.get(admin)).json()["maintenance"]["rows"][0]["name_en"] == "Fan vibration"

        user = users["maintenance"]
        pause = await client.patch(f"{staff}/maintenance/MNT-2/status", json={
            "active": False, "revision": spare["updated_at"],
        })
        assert pause.status_code == 200
        assert (await client.get(staff)).json()["maintenance"]["rows"][1]["is_active"] is False
        saved = await client.post(f"{staff}/requests", json={
            "catalog": "maintenance", "operation": "delete", "target_id": spare["id"],
            "revision": pause.json()["updated_at"], "reason": "Retired",
        })
        delete_ticket = saved.json()["id"]
        saved = await client.post(f"{staff}/requests", json={
            "catalog": "maintenance", "operation": "add", "reason": "New issue type",
            "fields": {"name_vi": "Nứt cửa kính", "name_en": "Cracked glass door", "category": "door_lock"},
        })
        add_ticket = saved.json()["id"]
        saved = await client.post(f"{staff}/requests", json={
            "catalog": "maintenance", "operation": "add", "reason": "Duplicate proposal",
            "fields": {"name_vi": "Cửa sổ nứt", "name_en": "Cracked window", "category": "other"},
        })
        reject_ticket = saved.json()["id"]

        user = users["admin"]
        assert (await publish(delete_ticket)).json()["status"] == "approved"
        assert (await publish(add_ticket)).json()["status"] == "approved"
        rejected = await client.post(f"{admin}/requests/{reject_ticket}/review", json={
            "decision": "rejected", "note": "Already handled",
        })
        assert rejected.json()["review_note"] == "Already handled"
        assert len(syncs) == 4
        user = users["maintenance"]
        rows = (await client.get(staff)).json()["maintenance"]["rows"]
        assert {row["name_en"] for row in rows} == {"Fan vibration", "Cracked glass door"}
        assert (await client.patch(f"{staff}/maintenance/MNT-2/status", json={
            "active": True, "revision": pause.json()["updated_at"],
        })).status_code == 404
    engine.dispose()


@pytest.mark.asyncio
async def test_admin_catalog_exports_existing_data_and_updates_rows_atomically(monkeypatch, tmp_path):
    index = chromadb.EphemeralClient(settings=Settings(anonymized_telemetry=False))
    collection = index.create_collection(f"catalog-test-{uuid4().hex}", embedding_function=CatalogTestEmbedding())
    monkeypatch.setattr(knowledge_revision, "_revision_path", lambda: tmp_path / "revision.txt")
    monkeypatch.setattr(service_catalog_index, "get_concierge_collection", lambda: collection)
    monkeypatch.setattr(chroma, "get_concierge_collection", lambda _: collection)
    monkeypatch.setattr(obsidian_service, "get_concierge_collection", lambda _: collection)
    vault = tmp_path / "vault"
    vault.mkdir()
    file = vault / "hotel_en.md"
    file.write_text("# Hotel information\nReception is available 24 hours a day.", encoding="utf-8")
    obsidian_service.obsidian_service.sync_vault_to_chroma(str(vault))

    engine = create_engine("sqlite://")
    tables = [Department.__table__, CatalogChangeRequest.__table__,
              *dict.fromkeys(model.__table__ for model, _, _ in CATALOGS.values())]
    Base.metadata.create_all(engine, tables=tables)
    with engine.begin() as connection:
        async def execute_seed(stmt):
            connection.execute(stmt)

        seed_connection = SimpleNamespace(dialect=connection.dialect, execute=execute_seed)
        await seed_guest_service_options(seed_connection)
    with Session(engine) as session:
        department = Department(id="DEP-ROOM", code="ROOM", name="Room Service")
        food = FoodItem(id="FOOD-1", name="Tea")
        menu = Menu(id="MENU-1", name="Breakfast")
        session.add_all([
            ServiceType(id="ST-TOWEL", code="TOWEL", name="Towels", department=department,
                        description="Extra bath towels", is_active=True),
            ServiceType(id="ST-CLEAN", code="CLEAN", name="Cleaning", department=department, is_active=False),
            MenuItem(id="ITEM-1", food_item=food, menu=menu, name="Tea", price=20000),
        ])
        session.commit()

    app = FastAPI()
    app.include_router(router)
    app.include_router(guest_catalog_router)
    editor = SimpleNamespace(default_dashboard="room_service")
    app.dependency_overrides[get_current_user] = lambda: editor

    async def test_session():
        with Session(engine) as session:
            yield CatalogTestSession(session)

    app.dependency_overrides[get_db] = test_session
    route = "/admin/service-catalog"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.get(route)).status_code == 403
        editor.default_dashboard = "admin_portal"
        results = (await client.get(route)).json()
        assert set(results) == set(CATALOGS)
        assert "image_url" in results["dishes"]["columns"]
        assert results["menu-items"]["rows"][0]["menu_name"] == "Breakfast"
        rows = {row["id"]: row for row in results["types"]["rows"]}
        assert rows["ST-TOWEL"]["department"] == "Room Service"
        assert rows["ST-TOWEL"]["description"] == "Extra bath towels"
        assert rows["ST-CLEAN"]["is_active"] is False
        assert {key: len(results[key]["rows"]) for key in ("bell", "reception", "taxi")} == {
            "bell": 6, "reception": 8, "taxi": 4,
        }

        entries = [
            {"id": "ST-CLEAN", "revision": rows["ST-CLEAN"]["updated_at"], "fields": {"name": "Housekeeping"}},
            {"id": "ST-TOWEL", "revision": "stale", "fields": {"name": "Fresh towels"}},
        ]
        rejected = await client.put(f"{route}/types", json={"entries": entries})
        assert rejected.status_code == 409
        assert not collection.get(where={"source": "service_catalog"}, include=[])["ids"]
        current = (await client.get(route)).json()["types"]["rows"]
        assert {row["id"]: row["name"] for row in current} == {"ST-CLEAN": "Cleaning", "ST-TOWEL": "Towels"}

        entries[1]["revision"] = rows["ST-TOWEL"]["updated_at"]
        revision = knowledge_revision.get_knowledge_revision()
        applied = await client.put(f"{route}/types", json={"entries": entries})
        assert applied.json() == {"updated": 2, "knowledge_synced": True}
        assert knowledge_revision.get_knowledge_revision() != revision
        current = (await client.get(route)).json()["types"]["rows"]
        assert {row["name"] for row in current} == {"Housekeeping", "Fresh towels"}
        assert "Fresh towels" in await chroma.query_rag_context("Fresh towels", n_results=1, language="en-US")
        assert collection.get(ids=["service_catalog:types:ST-TOWEL:vi"])["metadatas"][0]["language"] == "vi"
        assert not collection.get(ids=["service_catalog:types:ST-CLEAN:en"], include=[])["ids"]
        assert "20000 VND" in collection.get(ids=["service_catalog:menu-items:ITEM-1:en"])["documents"][0]

        file.write_text("# Hotel information\nReception can assist all hotel guests.", encoding="utf-8")
        obsidian_service.obsidian_service.sync_vault_to_chroma(str(vault))
        assert "Fresh towels" in await chroma.query_rag_context("Fresh towels", n_results=1, language="en-US")
        assert "assist all hotel guests" in collection.get(where={"source": "obsidian"})["documents"][0]

        def unavailable_index():
            raise ConnectionError("Test index unavailable")

        with monkeypatch.context() as unavailable:
            unavailable.setattr(service_catalog_index, "get_concierge_collection", unavailable_index)
            applied = await client.put(f"{route}/types", json={"entries": [{
                "id": row["id"], "revision": row["updated_at"], "fields": {"is_active": False},
            } for row in current if row["id"] == "ST-TOWEL"]})
            assert applied.json() == {"updated": 1, "knowledge_synced": False}
            current = (await client.get(route)).json()["types"]["rows"]
            assert not next(row for row in current if row["id"] == "ST-TOWEL")["is_active"]
            assert (await client.post(f"{route}/sync-knowledge")).status_code == 503

        retried = await client.post(f"{route}/sync-knowledge")
        assert retried.json() == {"knowledge_synced": True}
        assert not collection.get(ids=["service_catalog:types:ST-TOWEL:en"], include=[])["ids"]
        assert collection.get(where={"source": "obsidian"}, include=[])["ids"]
        bell = results["bell"]["rows"][0]
        applied = await client.put(f"{route}/bell", json={"entries": [{
            "id": bell["id"], "revision": bell["updated_at"], "fields": {"name_en": "New luggage service name"},
        }]})
        assert applied.json() == {"updated": 1, "knowledge_synced": True}
        with engine.begin() as connection:
            await seed_guest_service_options(SimpleNamespace(dialect=connection.dialect, execute=execute_seed))
        options = (await client.get("/service-options/bell")).json()
        assert any(option["name_en"] == "New luggage service name" for option in options)
        assert "New luggage service name" in await chroma.query_rag_context(
            "New luggage service name", n_results=2, language="en-US",
        )
    engine.dispose()


@pytest.mark.asyncio
async def test_rag_warmup_and_laptop_workers_hardening(monkeypatch, tmp_path):
    import asyncio
    from app.core.config import settings as app_settings
    from app.api.v1.endpoints.operations import (
        admin_service_catalog,
        kitchen,
        kitchen_menus,
        maintenance,
        robot_hardware,
        room_service,
    )

    index = chromadb.EphemeralClient(settings=Settings(anonymized_telemetry=False))
    collection = index.create_collection(f"warmup-test-{uuid4().hex}", embedding_function=CatalogTestEmbedding())
    collection.add(
        ids=["doc-1"],
        documents=["Infinity pool is open from 6:00 to 22:00 on Floor 10."],
        metadatas=[{"language": "en-US", "filename": "pool_en.md"}],
    )
    monkeypatch.setattr(knowledge_revision, "_revision_path", lambda: tmp_path / "revision.txt")
    monkeypatch.setattr(chroma, "get_concierge_collection", lambda _: collection)

    assert await chroma.warm_up_rag_index() is True
    assert float(app_settings.CHAT_GRAPH_TIMEOUT_SECONDS) >= 8.0
    for mod in (kitchen, kitchen_menus, maintenance, room_service):
        assert mod.schedule_service_knowledge_sync is admin_service_catalog.schedule_service_knowledge_sync

    # Verify schedule_service_knowledge_sync invalidates immediately and coalesces concurrent saves.
    sync_calls = []
    started = asyncio.Event()
    release = asyncio.Event()

    class DummySessionCtx:
        async def __aenter__(self):
            return SimpleNamespace()

        async def __aexit__(self, exc_type, exc, tb):
            return False

    async def fake_refresh(_session):
        sync_calls.append(1)
        started.set()
        await release.wait()
        return True

    monkeypatch.setattr(admin_service_catalog, "AsyncSessionLocal", lambda: DummySessionCtx())
    monkeypatch.setattr(admin_service_catalog, "refresh_service_knowledge", fake_refresh)
    rev_before = knowledge_revision.get_knowledge_revision()
    admin_service_catalog.schedule_service_knowledge_sync()
    rev_after = knowledge_revision.get_knowledge_revision()
    assert rev_after != rev_before
    await started.wait()
    # Two rapid edits while a sync is running coalesce into a single follow-up pass.
    admin_service_catalog.schedule_service_knowledge_sync()
    admin_service_catalog.schedule_service_knowledge_sync()
    release.set()
    if admin_service_catalog._bg_sync_task is not None:
        await admin_service_catalog._bg_sync_task
    assert len(sync_calls) == 2

    async def failing_get(*args, **kwargs):
        raise ConnectionError("Pi 5 offline")

    monkeypatch.setattr(robot_hardware.httpx.AsyncClient, "get", failing_get)
    power = await robot_hardware.get_robot_power_status()
    assert power["online"] is False
    assert power["battery"] is None
