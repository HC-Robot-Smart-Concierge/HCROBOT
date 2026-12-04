from uuid import uuid4
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.api.v1.endpoints.ai import router as ai_router
from app.api.v1.endpoints.auth import get_current_user
from app.api.v1.endpoints.operations import room_service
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
    models = (Hotel, Room, ChatSession, ChatMessage, Feedback, RoomServiceOrder)
    Base.metadata.create_all(engine, tables=[model.__table__ for model in models])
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
    app.include_router(ai_router, prefix="/ai")
    app.dependency_overrides[get_db] = get_test_db
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(default_dashboard="reception")
    yield app, engine
    for number in ("301", "302"):
        ROOM_PIN_ATTEMPTS.pop(number, None)
    engine.dispose()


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
            assert db.get(ChatSession, session_id).room_number is None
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
            card = await client.post("/rooms/verify-nfc", json={
                "tagCode": "test-card-301", "session_id": card_session_id, "skip_ticket_creation": True,
            })
            assert card.status_code == 200
            assert card.json()["room_number"] == "301"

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
            assert db.get(ChatSession, session_id).room_number == "301"
    finally:
        session_manager.reset_session(session_id)
        session_manager.reset_session(card_session_id)
