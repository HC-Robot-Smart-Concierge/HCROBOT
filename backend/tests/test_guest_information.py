import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.api.v1.endpoints.operations import taxi
from app.schemas.ai import ChatRequest
from app.schemas.operations import TaxiRequestCreate
from app.services.ai import guest_information
from app.services.ai.ai_chat_service import process_chat_request
from app.services.ai.ai_chat_stream import generate_chat_stream
from app.services.ai.session_manager import session_manager


@pytest.fixture(autouse=True)
def information_dependencies(monkeypatch):
    async def cached_speech(*args, cache_only, **kwargs):
        assert cache_only
        return {"audio_base64": None, "mime_type": "audio/mp3"}

    monkeypatch.setattr(guest_information.tts_service, "synthesize_with_details", cached_speech)
    monkeypatch.setattr(session_manager, "validate_room_session", AsyncMock(side_effect=AssertionError("unexpected room lookup")))
    for session in ("information-test", "other-guest"):
        session_manager.reset_session(session)
    yield
    for session in ("information-test", "other-guest"):
        session_manager.reset_session(session)


@pytest.mark.asyncio
@pytest.mark.parametrize(("prompt", "fragment"), [
    ("Dịch vụ phòng có gì?", "khăn tắm"),
    ("Cho hỏi dịch vụ phòng bên mình có gì vậy?", "giặt ủi"),
    ("What do you offer for room service?", "extra towels"),
    ("Khách sạn AURORA ở đâu?", "5 đường Trường Sa"),
    ("What is the hotel address?", "5 Truong Sa Street"),
])
async def test_common_questions_return_without_database_or_speech_generation(prompt, fragment):
    response = await process_chat_request(None, ChatRequest(prompt=prompt, session_id="information-test", room_number="301"))
    assert response.model_used == "guest_information_fast_path"
    assert fragment in response.response
    assert response.action == "none"
    assert response.current_room_number is None


@pytest.mark.asyncio
async def test_beach_recommendation_waits_for_consent_then_keeps_destination():
    async def ask(prompt, session="information-test"):
        return await process_chat_request(None, ChatRequest(prompt=prompt, session_id=session))

    offer = await ask("Tôi muốn đi biển gần khách sạn")
    assert "Non Nước" in offer.response and "taxi" in offer.response
    assert offer.await_taxi_confirmation and offer.action == "none" and not offer.ticket_created

    other_request = ChatRequest(prompt="Đồng ý", session_id="other-guest")
    assert await guest_information.guest_information_reply(other_request, "other-guest", "Tiếng Việt", "vi-VN") is None

    accepted = await ask("Dạ đặt taxi giúp tôi")
    assert accepted.action == "book_taxi"
    assert accepted.taxi_destination == "Bãi biển Non Nước"
    assert not accepted.ticket_created

    await ask("Tôi muốn đi biển")
    rejected = await ask("Không, cảm ơn")
    assert rejected.action == "none" and rejected.taxi_destination is None
    assert not rejected.await_taxi_confirmation


@pytest.mark.asyncio
async def test_streaming_keeps_selected_beach_and_does_not_create_ticket():
    async def ask(prompt):
        request = ChatRequest(prompt=prompt, session_id="information-test", language="English")
        return [json.loads(event.removeprefix("data: ")) async for event in generate_chat_stream(request)]

    events = await ask("I want to go to My Khe Beach")
    assert [event["event"] for event in events] == ["ack", "token", "done"]
    assert events[-1]["await_taxi_confirmation"]
    confirmed = (await ask("Could you book a taxi for me?"))[-1]
    assert confirmed["action"] == "book_taxi"
    assert confirmed["taxi_destination"] == "My Khe Beach"
    assert not confirmed["ticket_created"]


@pytest.mark.asyncio
async def test_an_unrelated_turn_invalidates_offer_and_specific_requests_bypass_fast_path():
    async def match(prompt):
        request = ChatRequest(prompt=prompt, session_id="information-test")
        return await guest_information.guest_information_reply(request, request.session_id, "Tiếng Việt", "vi-VN")

    assert (await match("Tôi muốn đi biển")).await_taxi_confirmation
    assert await match("Cho tôi hai khăn tắm") is None
    assert await match("Đồng ý") is None
    assert await match("Dịch vụ phòng giá bao nhiêu?") is None
    assert await match("Kiểm tra tiến độ dọn phòng") is None


@pytest.mark.asyncio
async def test_expired_offer_cannot_book_a_taxi(monkeypatch):
    async def match(prompt):
        request = ChatRequest(prompt=prompt, session_id="information-test")
        return await guest_information.guest_information_reply(request, request.session_id, "Tiếng Việt", "vi-VN")

    monkeypatch.setattr(guest_information, "monotonic", lambda: 100)
    assert (await match("Tôi muốn đi biển")).await_taxi_confirmation
    monkeypatch.setattr(guest_information, "monotonic", lambda: 191)
    assert await match("Đồng ý") is None


@pytest.mark.asyncio
async def test_concierge_ticket_keeps_confirmed_destination(monkeypatch):
    notification = AsyncMock()
    monkeypatch.setattr(taxi, "create_department_notification", notification)
    room = SimpleNamespace(status="OCCUPIED", current_guest_name="Guest", current_guest_phone=None, room_phone=None)
    db = SimpleNamespace(execute=AsyncMock(return_value=SimpleNamespace(scalar_one_or_none=lambda: room)))
    repository = AsyncMock()
    repository.ensure_taxi_catalog.return_value = ("DEP-TAXI", "ST-TAXI")

    async def assign_ticket_id(request):
        request.id = "taxi-test-ticket"

    repository.create.side_effect = assign_ticket_id
    request = TaxiRequestCreate(booking_mode="assistance", room_number="301", destination="Bãi biển Non Nước")

    response = await taxi.create_taxi_request(request, repository, db)

    assert response.destination == "Bãi biển Non Nước"
    assert notification.await_args.kwargs["department"] == "Concierge"
    assert "Bãi biển Non Nước" in notification.await_args.kwargs["description"]
