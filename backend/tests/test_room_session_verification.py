from typing import cast
from uuid import uuid4
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import Table, create_engine
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from app.api.v1.endpoints.ai import router as ai_router
from app.api.v1.endpoints.auth import get_current_user
from app.api.v1.endpoints.operations import room_service, taxi as taxi_endpoints
from app.api.v1.endpoints.operations.reception_rooms import ROOM_PIN_ATTEMPTS, router as rooms_router
from app.core.database import Base, get_db
from app.models.chat_session import ChatMessage, ChatSession
from app.models.feedback import Feedback
from app.models.hotel import Hotel, Room
from app.models.room_service import RoomServiceOrder
from app.services.ai.session_manager import session_manager


class RoomTestSession:
    def __init__(self, session):
        self.session = session

    async def execute(self, statement):
        return self.session.execute(statement)

    async def flush(self):
        self.session.flush()

    async def commit(self):
        self.session.commit()

    async def rollback(self):
        self.session.rollback()

    async def refresh(self, record):
        self.session.refresh(record)

    def add(self, record):
        self.session.add(record)

    def add_all(self, records):
        self.session.add_all(records)


@pytest.fixture
def room_test_app(monkeypatch):
    engine = create_engine("sqlite://")
    from app.api.v1.endpoints.operations.admin_service_catalog import CATALOGS
    from app.models.catalog_change_request import CatalogChangeRequest
    models = (Hotel, Room, ChatSession, ChatMessage, Feedback, RoomServiceOrder, CatalogChangeRequest,
              *dict.fromkeys(model for key, (model, _, _) in CATALOGS.items() if key != "types"))
    Base.metadata.create_all(engine, tables=[cast(Table, model.__table__) for model in models])
    with Session(engine) as db:
        db.add(Hotel(id="HTL-TEST", name="Test Hotel", address="Test address"))
        db.add_all([
            Room(id="ROOM-301", hotel_id="HTL-TEST", room_number="301", status="AVAILABLE"),
            Room(id="ROOM-302", hotel_id="HTL-TEST", room_number="302", status="AVAILABLE"),
        ])
        db.commit()

    async def get_test_db():
        with Session(engine, expire_on_commit=False) as db:
            yield RoomTestSession(db)

    async def create_order(order, db, repo):
        return {
            "id": "ORDER-TEST", "order_number": "RS-TEST", "room_number": order.room_number,
            "status": "Pending", "items": [], "note": None, "image_url": None, "total_amount": 0,
            "is_service_request": True, "progress": 0, "est_completion": None, "assigned_robot_id": None,
            "assigned_staff_name": None,
            "created_at": "2026-01-01T00:00:00", "updated_at": "2026-01-01T00:00:00",
        }

    monkeypatch.setattr(room_service, "execute_create_room_service_order", create_order)
    app = FastAPI()
    app.include_router(rooms_router)
    app.include_router(room_service.router)
    app.include_router(taxi_endpoints.router)
    app.include_router(ai_router, prefix="/ai")
    app.dependency_overrides[get_db] = get_test_db
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(default_dashboard="reception")
    yield app, engine
    for number in ("301", "302"):
        ROOM_PIN_ATTEMPTS.pop(number, None)
    engine.dispose()


@pytest.mark.asyncio
async def test_pho_order_keeps_its_destination_when_room_is_given_next_turn(room_test_app, monkeypatch):
    from unittest.mock import AsyncMock
    from app.models.menu import FoodItem, Menu, MenuItem
    from app.services.ai import ai_chat_service, concierge_graph
    from app.services.cache.redis_service import redis_service

    app, engine = room_test_app
    with Session(engine) as db:
        menu = Menu(name="Bữa sáng")
        db.add_all([
            MenuItem(id="pho1", menu=menu, food_item=FoodItem(name="Phở Bò Tái Nạm"), price=65000),
            MenuItem(id="pho2", menu=menu, food_item=FoodItem(name="Phở Bò Tái Nạm Wagyu"), price=175000),
        ])
        db.commit()
    sid = f"session_kiosk_{uuid4().hex}"
    monkeypatch.setattr(concierge_graph, "query_room_order_status_db",
                        AsyncMock(return_value={"exists": True, "is_occupied": True, "room_number": "301"}))
    monkeypatch.setattr(ai_chat_service.tts_service, "synthesize_with_details",
                        AsyncMock(return_value={"audio_base64": None, "mime_type": "audio/mp3"}))
    monkeypatch.setattr(redis_service, "get_ai_cache", AsyncMock(return_value=None))
    monkeypatch.setattr(redis_service, "set_ai_cache", AsyncMock())
    prompt = "Tôi muốn gọi hai tô phở bò tái nạm"
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            async def chat(text):
                r = await client.post("/ai/chat", json={"session_id": sid, "prompt": text, "language": "Tiếng Việt"})
                assert r.status_code == 200
                return r.json()

            clarification = await chat("Tôi muốn gọi một tô phở bò")
            assert "Wagyu" in clarification["response"]
            assert not clarification["require_room_pin"] and not clarification["ticket_code"]
            assert clarification["catalog_match"]["reason"] == "choose"
            first = await chat(prompt)
            assert first["missing_room_number"] and not first["ticket_code"]
            second = await chat("Phòng 301")
            assert second["require_room_pin"] and second["target_room_number"] == "301"
            assert second["pending_service_action"] == "food_order"
            assert second["pending_service_items"] == prompt
            assert first["catalog_match"] == second["catalog_match"]
            line = second["catalog_match"]["lines"][0]
            assert (line["menu_item_id"], line["qty"], line["price"]) == ("pho1", 2, 65000)
            assert not second["ticket_code"]
    finally:
        session_manager.reset_session(sid)


@pytest.mark.asyncio
async def test_authenticated_stream_rechecks_menu_and_never_orders_on_ambiguity(room_test_app, monkeypatch):
    import json
    from contextlib import asynccontextmanager
    from unittest.mock import AsyncMock
    from app.models.menu import FoodItem, Menu, MenuItem
    from app.schemas.ai import ChatRequest
    from app.services.ai import ai_chat_stream, concierge_graph

    _, engine = room_test_app
    sid = f"session_kiosk_{uuid4().hex}"
    with Session(engine) as db:
        menu = Menu(name="Mùa hè")
        db.add_all([MenuItem(id="pink", menu=menu, food_item=FoodItem(name="Mây hồng bạc hà"), price=65000),
                    MenuItem(id="red", menu=menu, food_item=FoodItem(name="Mây hồng dâu tây"), price=75000)])
        db.commit()

    @asynccontextmanager
    async def test_db():
        with Session(engine) as db:
            yield RoomTestSession(db)

    async def ask(prompt):
        request = ChatRequest(session_id=sid, prompt=prompt, language="Tiếng Việt")
        events = [json.loads(chunk.removeprefix("data: ")) async for chunk in ai_chat_stream.generate_chat_stream(request)]
        return next(event for event in events if event["event"] == "done")

    create = AsyncMock(return_value=SimpleNamespace(ticket_code="TEST-123"))
    monkeypatch.setattr(ai_chat_stream, "AsyncSessionLocal", test_db)
    monkeypatch.setattr(ai_chat_stream, "execute_create_room_service_order", create)
    monkeypatch.setattr(concierge_graph, "query_room_order_status_db", AsyncMock(return_value={"is_occupied": True}))
    monkeypatch.setattr(session_manager, "validate_room_session", AsyncMock(return_value="301"))
    monkeypatch.setattr(session_manager, "is_room_authenticated", lambda *args, **kwargs: True)
    try:
        response = await ask("Tôi muốn gọi hai ly mây hồng")
        assert response["catalog_match"]["reason"] == "choose"
        assert not response["require_room_pin"] and not response["ticket_code"]
        create.assert_not_awaited()
        response = await ask("Mây hồng dâu tây")
        assert response["ticket_code"] == "TEST-123"
        create.assert_awaited_once()
        order = create.await_args.args[0]
        assert not order.is_service_request and order.room_number == "301"
        assert (order.items[0].menu_item_id, order.items[0].qty, order.items[0].price) == ("red", 2, 75000)
        with Session(engine) as db:
            db.get(MenuItem, "red").is_available = False
            db.commit()
        response = await ask("Cho tôi một mây hồng dâu tây")
        assert response["catalog_match"]["reason"] == "unavailable"
        assert not response["ticket_code"]
        create.assert_awaited_once()
    finally:
        session_manager.reset_session(sid)


@pytest.mark.asyncio
async def test_lost_item_reporting_opens_bell_form_without_creating_order():
    from app.services.ai import concierge_graph

    sid = f"session_kiosk_{uuid4().hex}"
    try:
        state = {"session_id": sid, "prompt": "quên đồ", "lang_code": "vi-VN"}
        state.update(await concierge_graph.intent_router_node(state))
        result = await concierge_graph.service_fsm_node(state)
        assert result["trigger_menu"] == "bellman"
        assert result["menu_prefill"]["service_key"] == "lost_found"
        assert not result["require_room_pin"]
    finally:
        session_manager.reset_session(sid)


@pytest.mark.asyncio
@pytest.mark.parametrize("prompt,expected", [
    ("Tôi muốn gọi một tô phở bò phòng 301", "food_order"),
    ("Toi muon goi mot to pho bo phong 301", "food_order"),
    ("Vui lòng mang lên một tô phở bò phòng 301", "food_order"),
    ("I would like spaghetti for room 301", "food_order"),
    ("Mang lên phòng 301 một ly cà phê", "food_order"),
    ("Cho tôi một đĩa nem rán phòng 301", "food_order"),
    ("Cho phong 301 2 goi", "housekeeping"),
    ("Cho tôi thêm hai cái gối phòng 301", "housekeeping"),
    ("Mang lên phòng 301 hai khăn tắm", "amenity_order"),
    ("I need an iron in room 301", "housekeeping"),
    ("Mang lên phòng 301 một ly sạch", "amenity_order"),
    ("Tôi muốn giặt ủi phòng 301", "laundry"),
    ("Tôi muốn gọi phở bò và thêm hai khăn tắm phòng 301", None),
])
async def test_voice_order_destination_survives_pin(room_test_app, monkeypatch, prompt, expected):
    from unittest.mock import AsyncMock, Mock
    from app.services.ai import ai_chat_stream, concierge_graph
    from app.services.ai.catalog_match import resolve_catalog_request
    from app.models.menu import FoodItem, Menu, MenuItem
    from app.models.room_service import RoomServiceCatalogItem

    _, engine = room_test_app
    with Session(engine) as db:
        menu = Menu(name="Menu")
        db.add_all([MenuItem(menu=menu, food_item=FoodItem(name=name), price=50000)
                    for name in ["Phở bò", "Spaghetti", "Cà phê", "Nem rán"]])
        db.add_all([RoomServiceCatalogItem(name="Ly sạch"), RoomServiceCatalogItem(name="Khăn tắm")])
        db.commit()
        match = await resolve_catalog_request(RoomTestSession(db), prompt)
    sid = f"session_kiosk_{uuid4().hex}"
    monkeypatch.setattr(concierge_graph, "query_room_order_status_db",
                        AsyncMock(return_value={"exists": True, "is_occupied": True, "room_number": "301"}))
    create = AsyncMock(return_value=SimpleNamespace(order_number="TEST-1"))
    monkeypatch.setattr(ai_chat_stream, "execute_create_room_service_order", create)
    try:
        state = {"prompt": prompt, "session_id": sid, "room_number": "301", "lang_code": "vi-VN", "catalog_match": match}
        state.update(await concierge_graph.intent_router_node(state))
        before = await concierge_graph.service_fsm_node(state)
        after = await concierge_graph.service_fsm_node({**state, "is_room_authenticated": True})
        if expected is None:
            for result in (before, after):
                assert result["action"] == "conversation" and not result["require_room_pin"]
                assert result["pending_service_action"] is None
            return
        assert before["require_room_pin"] and not after["require_room_pin"]
        assert before["pending_service_action"] == after["pending_service_action"] == expected
        await ai_chat_stream._submit_room_service_for_chat(Mock(), "301", state["action"], state["items"], False, match)
        assert create.await_args.args[0].is_service_request == (expected != "food_order")
    finally:
        session_manager.reset_session(sid)


@pytest.mark.asyncio
@pytest.mark.parametrize("background", [False, True])
@pytest.mark.parametrize("items,service,department", [
    ("Vui lòng gọi một tô phở bò", False, "Kitchen"),
    ("Thêm 2 gối", True, "Room Service"),
])
async def test_voice_order_only_notifies_responsible_team_and_billing(monkeypatch, background, items, service, department):
    from unittest.mock import AsyncMock, Mock
    from app.api.v1.endpoints.operations import room_service_helpers as orders
    from app.services.ai import ai_ticket_handlers

    db = Mock(execute=AsyncMock(return_value=Mock()), commit=AsyncMock(), refresh=AsyncMock())
    db.execute.return_value.scalars.return_value.first.return_value = None
    notify = AsyncMock()
    monkeypatch.setattr(orders, "create_department_notification", notify)
    monkeypatch.setattr(orders.notification_manager, "broadcast_order_created", AsyncMock())
    if background:
        db.execute.return_value.scalar_one_or_none.return_value = None
        db.execute.return_value.mappings.return_value.all.return_value = [
            dict(id="M1", catalog="dining", name="Phở bò", name_en=None, active=True, price=65000, food_item_id="F1")
        ]
        db.scalars = AsyncMock(return_value=[SimpleNamespace(id="M1", food_item_id="F1",
            food_item=SimpleNamespace(id="F1", name="Phở bò"), price=65000)])
        await ai_ticket_handlers.handle_room_service_or_restaurant_ticket(db, "301", items)
    else:
        repo = Mock(find_room=AsyncMock(return_value=None), lookup_room_service_catalog_item=AsyncMock(return_value=None),
                    lookup_food_and_menu_item=AsyncMock(return_value=(None, None)))
        order = orders.RoomServiceOrderCreate(room_number="301", items=[{"name": items, "qty": 1}], is_service_request=service)
        await orders.execute_create_room_service_order(order, db, repo)
    assert [call.kwargs["department"] for call in notify.await_args_list] == [department, "Reception"]
    assert db.add.call_args_list[0].args[0].department_id == ("DEP-ROOMSERVICE" if service else "DEP-KITCHEN")


@pytest.mark.asyncio
async def test_vacant_room_candidate_does_not_bind_session_order_or_feedback(room_test_app):
    app, engine = room_test_app
    session_id = f"session_kiosk_{uuid4().hex}"
    try:
        session_manager.set_room_number(session_id, "301")
        session_manager.add_turn(session_id, "user", "Room service for room 301")
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(default_dashboard="robot_display")
            assert (await client.get("/rooms")).status_code == 403
            assert (await client.post("/rooms/301/check-in", json={
                "guest_name": "Test Guest", "identity_number": "55551234",
            })).status_code == 403
            failed = await client.post("/rooms/verify-pin", json={
                "room_number": "301", "pin": "0000", "session_id": session_id, "action": "verify_only",
            })
            assert failed.status_code == 400
            assert failed.json()["detail"]["not_checked_in"] is True
            assert failed.json()["detail"]["destination_key"] == "front_desk"
            assert (await client.get("/rooms/session", params={"session_id": session_id})).json() == {"room_number": None}
            assert session_manager.get_room_number(session_id) is None

            rejected = await client.post("/room-service/orders", json={
                "room_number": "301", "items": [], "room_session_id": session_id,
            })
            assert rejected.status_code == 403
            assert rejected.json()["detail"]["code"] == "room_session_required"

            # Even if the guest mentions the room again, persisted records stay anonymous.
            session_manager.set_room_number(session_id, "301")
            feedback = await client.post("/ai/feedback", json={
                "chat_session_id": session_id, "room_number": "301", "rating": 5,
            })
            assert feedback.status_code == 201
            assert feedback.json()["room_number"] is None
            assert (await client.post("/ai/session/flush", json={"session_id": session_id})).json()["saved"] is True
        with Session(engine) as db:
            saved_session = db.get(ChatSession, session_id)
            assert saved_session is not None
            assert saved_session.room_number is None
    finally:
        session_manager.reset_session(session_id)


@pytest.mark.asyncio
async def test_checkin_verification_and_checkout_invalidate_only_live_room_binding(room_test_app):
    app, engine = room_test_app
    session_id = f"session_kiosk_{uuid4().hex}"
    card_session_id = f"session_kiosk_{uuid4().hex}"
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            checked_in = await client.post("/rooms/301/check-in", json={
                "guest_name": "Test Guest", "identity_number": "55551234", "tagCode": "TEST-CARD-301",
            })
            assert checked_in.status_code == 200
            assert checked_in.json()["pin_code"] == "1234"
            verify = {"room_number": "301", "session_id": session_id, "action": "verify_only"}
            invalid = await client.post("/rooms/verify-pin", json={**verify, "pin": "0000"})
            assert invalid.status_code == 400
            assert not session_manager.is_room_authenticated(session_id, "301")
            verified = await client.post("/rooms/verify-pin", json={**verify, "pin": "1234"})
            assert verified.status_code == 200
            assert verified.json()["verified"] is True
            # Legacy NFC endpoint is removed; second session verifies by PIN only.
            removed_nfc = await client.post("/rooms/verify-nfc", json={
                "tagCode": "test-card-301", "session_id": card_session_id, "skip_ticket_creation": True,
            })
            assert removed_nfc.status_code == 404
            second_pin = await client.post("/rooms/verify-pin", json={
                "room_number": "301", "pin": "1234", "session_id": card_session_id, "action": "verify_only",
            })
            assert second_pin.status_code == 200
            assert second_pin.json()["room_number"] == "301"

            session_manager.set_room_number(session_id, "302")
            not_checked_in = await client.post("/rooms/verify-pin", json={**verify, "room_number": "302", "pin": "0000"})
            assert not_checked_in.status_code == 400
            assert session_manager.get_room_number(session_id) == "301"
            assert (await client.get("/rooms/session", params={"session_id": session_id})).json() == {"room_number": "301"}
            feedback = await client.post("/ai/feedback", json={
                "chat_session_id": session_id, "room_number": "302", "rating": 5,
            })
            assert feedback.json()["room_number"] == "301"
            order = await client.post("/room-service/orders", json={
                "room_number": "301", "items": [], "room_session_id": session_id,
            })
            assert order.status_code == 201

            session_manager.add_turn(session_id, "user", "Please send another towel")
            checked_out = await client.post("/rooms/301/check-out")
            assert checked_out.status_code == 200
            assert checked_out.json()["pin_code"] is None
            assert (await client.get("/rooms/session", params={"session_id": card_session_id})).json() == {"room_number": None}
            assert (await client.post("/rooms/301/check-in", json={
                "guest_name": "Next Guest", "identity_number": "55555678",
            })).status_code == 200
            assert (await client.get("/rooms/session", params={"session_id": session_id})).json() == {"room_number": None}
            stale_order = await client.post("/room-service/orders", json={
                "room_number": "301", "items": [], "room_session_id": session_id,
            })
            assert stale_order.status_code == 403
            assert (await client.post("/ai/session/reset", json={"session_id": session_id})).status_code == 200
        with Session(engine) as db:
            saved_session = db.get(ChatSession, session_id)
            assert saved_session is not None
            assert saved_session.room_number == "301"
    finally:
        session_manager.reset_session(session_id)
        session_manager.reset_session(card_session_id)


@pytest.mark.asyncio
async def test_taxi_booking_blocks_unchecked_in_room_even_with_destination_or_question_words(room_test_app, monkeypatch):
    from app.services.ai import concierge_graph as graph_mod
    from app.services.ai.concierge_router_nodes import is_explicit_taxi_booking_request

    app, _ = room_test_app

    async def fake_room_status(room_num: str, is_en: bool = False, is_reject_inquiry: bool = False):
        if str(room_num).strip() == "302":
            return {"exists": True, "is_occupied": True, "room_number": "302"}
        return {
            "exists": True,
            "is_occupied": False,
            "room_number": str(room_num).strip(),
            "destination_key": "front_desk",
            "message": f"Dạ phòng {room_num} hiện chưa làm thủ tục nhận phòng. Quý khách vui lòng qua quầy Lễ tân để check-in trước khi sử dụng dịch vụ nhé ạ.",
        }

    monkeypatch.setattr(graph_mod, "query_room_order_status_db", fake_room_status)

    assert is_explicit_taxi_booking_request("Giá taxi ra sân bay bao nhiêu tiền?") is False
    assert is_explicit_taxi_booking_request("Đặt taxi đến sân bay cho phòng 301") is True

    unchecked_prompts = [
        "Đặt taxi ở phòng 301",
        "Đặt taxi đến sân bay cho phòng 301",
        "Đặt taxi đi Hội An ở phòng 301",
        "Phòng 301 có đặt taxi được không",
    ]
    for prompt in unchecked_prompts:
        sid = f"session_taxi_unchecked_{uuid4().hex}"
        try:
            res = await graph_mod.concierge_graph.ainvoke(
                {
                    "session_id": sid,
                    "prompt": prompt,
                    "language": "auto",
                    "lang_name": "Tiếng Việt",
                    "lang_code": "vi-VN",
                    "room_number": None,
                    "is_room_authenticated": False,
                    "chat_history": [],
                },
                config={"configurable": {"thread_id": sid}},
            )
            assert res.get("action") == "show_map"
            assert res.get("destination_key") == "front_desk"
            assert res.get("room_number") is None
            assert res.get("require_room_pin") is False
            assert session_manager.get_room_number(sid) is None
            assert "chưa làm thủ tục nhận phòng" in (res.get("response") or "")
        finally:
            session_manager.reset_session(sid)

    # Checked-in room 302 without PIN session must request PIN verification (never claim booked).
    sid_ok = f"session_taxi_checkedin_{uuid4().hex}"
    try:
        res_ok = await graph_mod.concierge_graph.ainvoke(
            {
                "session_id": sid_ok,
                "prompt": "Đặt taxi đến sân bay cho phòng 302",
                "language": "auto",
                "lang_name": "Tiếng Việt",
                "lang_code": "vi-VN",
                "room_number": None,
                "is_room_authenticated": False,
                "chat_history": [],
            },
            config={"configurable": {"thread_id": sid_ok}},
        )
        assert res_ok.get("action") == "book_taxi"
        assert res_ok.get("require_room_pin") is True
        assert res_ok.get("target_room_number") == "302"
    finally:
        session_manager.reset_session(sid_ok)

    # Direct REST endpoint rejects unchecked-in room 301 for both assistance and trip modes.
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        res_assist = await client.post("/taxi/requests", json={"booking_mode": "assistance", "room_number": "301"})
        res_trip = await client.post("/taxi/requests", json={"booking_mode": "trip", "room_number": "301", "destination": "Airport"})
        assert res_assist.status_code == 400
        assert res_trip.status_code == 400


@pytest.mark.asyncio
async def test_unverified_room_never_leaks_into_room_service_menu_on_next_turn(room_test_app, monkeypatch):
    from unittest.mock import AsyncMock
    from app.schemas.ai import ChatRequest
    from app.services.ai import ai_chat_service, concierge_graph as graph_mod

    _, engine = room_test_app

    async def fake_room_status(room_num: str, is_en: bool = False, is_reject_inquiry: bool = False):
        if str(room_num).strip() == "302":
            return {"exists": True, "is_occupied": True, "room_number": "302"}
        return {
            "exists": True,
            "is_occupied": False,
            "room_number": str(room_num).strip(),
            "destination_key": "front_desk",
            "message": f"Dạ phòng {room_num} hiện chưa làm thủ tục nhận phòng. Quý khách vui lòng qua quầy Lễ tân trước khi sử dụng dịch vụ ạ.",
        }

    monkeypatch.setattr(graph_mod, "query_room_order_status_db", fake_room_status)
    monkeypatch.setattr(
        ai_chat_service.tts_service,
        "synthesize_with_details",
        AsyncMock(return_value={"audio_base64": None, "mime_type": "audio/mp3"}),
    )

    sid_vacant = f"session_leak_vacant_{uuid4().hex}"
    sid_unverified = f"session_leak_unverified_{uuid4().hex}"
    try:
        with Session(engine) as sync_db:
            db = cast(AsyncSession, RoomTestSession(sync_db))

            # Case 1: Mentioning unchecked-in room 301 in food menu request is rejected immediately,
            # and a subsequent "tôi muốn dịch vụ phòng" opens Room Service with NO room bound.
            r1 = await ai_chat_service.process_chat_request(
                db, ChatRequest(prompt="tôi muốn đặt đồ ăn phòng 301", session_id=sid_vacant, language="Tiếng Việt")
            )
            assert r1.action == "show_map"
            assert r1.destination_key == "front_desk"
            assert r1.trigger_menu is None
            assert r1.current_room_number is None
            assert r1.target_room_number is None
            assert session_manager.get_room_number(sid_vacant) is None

            r2 = await ai_chat_service.process_chat_request(
                db, ChatRequest(prompt="tôi muốn dịch vụ phòng", session_id=sid_vacant, language="Tiếng Việt")
            )
            assert r2.trigger_menu == "room_service"
            assert r2.current_room_number is None
            assert r2.target_room_number is None

            # Case 2: Mentioning occupied but PIN-unverified room 302 opens food menu for 302 on that turn,
            # but must NOT carry over to the next turn when the guest asks for room service without a room.
            r3 = await ai_chat_service.process_chat_request(
                db, ChatRequest(prompt="tôi muốn đặt đồ ăn phòng 302", session_id=sid_unverified, language="Tiếng Việt")
            )
            assert r3.trigger_menu == "food_menu"
            assert r3.target_room_number == "302"
            assert r3.current_room_number is None
            assert session_manager.get_room_number(sid_unverified) is None

            r4 = await ai_chat_service.process_chat_request(
                db, ChatRequest(prompt="tôi muốn dịch vụ phòng", session_id=sid_unverified, language="Tiếng Việt")
            )
            assert r4.trigger_menu == "room_service"
            assert r4.current_room_number is None
            assert r4.target_room_number is None

            # Case 3: Direct menu-open phrases with unchecked-in room 301 must redirect to front_desk
            # across Room Service, Food Menu, Maintenance, and Bellman (even on fast-path).
            for idx, phrase in enumerate([
                "mở dịch vụ phòng phòng 301",
                "mở dịch vụ phòng 301",
                "tôi muốn dịch vụ phòng 301",
                "tôi muốn massage phòng 301",
                "mở menu đồ ăn phòng 301",
                "mở báo hỏng phòng 301",
                "mở hỗ trợ hành lý phòng 301",
                "mở menu hành lý phòng 301",
            ]):
                sid_phrase = f"session_menu_vacant_{idx}_{uuid4().hex}"
                try:
                    resp = await ai_chat_service.process_chat_request(
                        db, ChatRequest(prompt=phrase, session_id=sid_phrase, language="Tiếng Việt")
                    )
                    assert resp.action == "show_map", f"Expected show_map for '{phrase}', got {resp.action}"
                    assert resp.destination_key == "front_desk", f"Expected front_desk for '{phrase}', got {resp.destination_key}"
                    assert resp.trigger_menu is None, f"Expected no menu for '{phrase}', got {resp.trigger_menu}"
                    assert resp.current_room_number is None
                    assert resp.target_room_number is None
                finally:
                    session_manager.reset_session(sid_phrase)

            # Checked-in room 302 on "mở dịch vụ phòng phòng 302" opens the room service menu cleanly without map overlay.
            sid_checked = f"session_menu_checked_{uuid4().hex}"
            try:
                resp_ok = await ai_chat_service.process_chat_request(
                    db, ChatRequest(prompt="mở dịch vụ phòng phòng 302", session_id=sid_checked, language="Tiếng Việt")
                )
                assert resp_ok.trigger_menu == "room_service"
                assert resp_ok.target_room_number == "302"
                assert resp_ok.destination_key is None
            finally:
                session_manager.reset_session(sid_checked)
    finally:
        session_manager.reset_session(sid_vacant)
        session_manager.reset_session(sid_unverified)
