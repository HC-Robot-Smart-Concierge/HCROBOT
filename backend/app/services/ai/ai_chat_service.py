import asyncio
import logging
import re
from sqlalchemy.ext.asyncio import AsyncSession
from langchain_core.runnables import RunnableConfig

from app.core.config import settings
from app.services.ai.catalog_match import resolve_catalog_request
from app.schemas.ai import ChatRequest, ChatResponse
from app.services.ai.ai_chat_stream import (
    _submit_bell_for_chat,
    _submit_maintenance_for_chat,
    _submit_room_service_for_chat,
    generate_chat_stream,
)
from app.services.ai.ai_poi_detector import _detect_destination_poi
from app.services.ai.ai_suggested_prompts import get_dynamic_suggested_prompts
from app.services.ai.ai_ticket_service import (
    background_extract_and_create_ticket,
    create_live_call_session,
)
from app.services.ai.concierge_graph import concierge_graph
from app.services.ai.concierge_router_nodes import (
    _BARE_NO_MORE_HELP_RE,
    ensure_followup_question,
    is_explicit_feedback_request,
)
from app.services.ai.guest_information import guest_information_reply
from app.services.ai.live_clock_knowledge import is_time_sensitive_prompt
from app.services.ai.ollama_service import ollama_service
from app.services.ai.prompt_guard import screen_guest_turn
from app.services.ai.session_manager import (
    extract_room_number,
    is_valid_hotel_room,
    session_manager,
)
from app.services.ai.tts_service import tts_service
from app.services.ai.speech_language import select_turn_language
from app.services.maintenance_request_service import is_fault_report
from app.services.cache.knowledge_revision import get_knowledge_revision

logger = logging.getLogger(__name__)

__all__ = [
    "process_chat_request",
    "generate_chat_stream",
    "_detect_destination_poi",
    "get_dynamic_suggested_prompts",
    "_submit_maintenance_for_chat",
    "_submit_bell_for_chat",
    "_submit_room_service_for_chat",
]


async def process_chat_request(db: AsyncSession, request: ChatRequest) -> ChatResponse:
    """
    Điều phối luồng xử lý câu thoại của khách:
    1. Cập nhật Session Memory (Số phòng & Ngữ cảnh đa lượt).
    2. Chạy LangGraph Concierge Harness (Fast-Path hoặc Ollama Generator).
    3. Cập nhật lượt hội thoại vào Session Memory.
    4. Tổng hợp giọng nữ cố định theo ngôn ngữ của lượt hội thoại.
    5. Xử lý tác vụ nghiệp vụ: Khởi tạo Live Video Call hoặc tạo Background Service Ticket.
    6. Nhận diện điểm đến POI cho bản đồ tương tác.
    """
    sid = request.session_id or "default_session"

    cur_lang_name, cur_lang_code = select_turn_language(
        request.prompt, request.language,
        request.preferred_language or session_manager.get_language(sid),
    )
    blocked = screen_guest_turn(request.prompt, sid, cur_lang_name, cur_lang_code)
    if blocked:
        return blocked

    # Room mentions are transient until PIN verification.
    extracted_from_prompt = extract_room_number(request.prompt)
    history = session_manager.get_history(sid)
    request = request.model_copy(update={"language": cur_lang_name})
    session_manager.set_language(sid, cur_lang_name)
    pending_before_info = session_manager.get_pending_intent(sid)
    if pending_before_info:
        session_manager.get_session(sid).pop("sightseeing_taxi_offer", None)
    information = (
        None
        if pending_before_info
        else await guest_information_reply(request, sid, cur_lang_name, cur_lang_code)
    )
    if information:
        return information
    verified_room = await session_manager.validate_room_session(db, sid)
    catalog_match = await resolve_catalog_request(
        db, request.prompt, previous_choice=session_manager.get_session(sid).pop("catalog_choice", None),
    )
    session_manager.clear_unverified_room(sid)
    pending_intent_cur = session_manager.get_pending_intent(sid)
    pending_wakeup_room = (
        pending_intent_cur.get("room_number")
        if (pending_intent_cur and pending_intent_cur.get("waiting_for_wakeup_time"))
        else None
    )
    if extracted_from_prompt and is_valid_hotel_room(extracted_from_prompt):
        current_room = extracted_from_prompt
    elif request.room_number and is_valid_hotel_room(request.room_number):
        current_room = str(request.room_number).strip()
    elif verified_room and is_valid_hotel_room(verified_room):
        current_room = verified_room
    elif pending_wakeup_room and is_valid_hotel_room(pending_wakeup_room):
        current_room = pending_wakeup_room
    else:
        current_room = None
    knowledge_revision = get_knowledge_revision()

    # Check optional shared answers only for eligible informational prompts.
    # Bỏ qua Redis Cache nếu:
    # 1. Session đang có pending_intent chờ khách bổ sung số phòng
    # 2. Câu hỏi kiểm tra tiến độ/trạng thái đơn món (cần dữ liệu DB thời gian thực của bếp)
    # 3. Yêu cầu dịch vụ cụ thể hoặc câu nói có số phòng hoặc mở menu
    from app.services.ai.constants import SERVICE_KEYWORDS, has_service_keyword
    prompt_lower_req = (request.prompt or "").lower()
    is_status_query_req = any(k in prompt_lower_req for k in SERVICE_KEYWORDS.get("query_order_status", []))
    pending_intent_exist = bool(session_manager.get_pending_intent(sid))
    has_room_in_prompt = bool(extracted_from_prompt or request.room_number)
    is_actionable_service = bool(catalog_match) or has_service_keyword(prompt_lower_req) or is_fault_report(request.prompt)
    is_menu_action = any(k in prompt_lower_req for k in ["menu", "thực đơn", "thuc don", "đặt món", "gọi món", "order", "đồ ăn", "thức ăn", "dịch vụ phòng", "room service"])
    is_feedback_or_closing = is_explicit_feedback_request(request.prompt) or bool(
        _BARE_NO_MORE_HELP_RE.match((request.prompt or "").strip())
    )
    is_time_sensitive = is_time_sensitive_prompt(request.prompt)

    from app.services.cache.redis_service import redis_service
    cached_ai = None
    if not request.rag_context and not pending_intent_exist and not is_status_query_req and not has_room_in_prompt and not is_actionable_service and not is_menu_action and not is_feedback_or_closing and not is_time_sensitive:
        # A remote cache outage must not delay a locally answerable kiosk turn.
        lookup = redis_service.get_ai_cache(request.prompt, cur_lang_code, knowledge_revision=knowledge_revision)
        try:
            cached_ai = await asyncio.wait_for(lookup, timeout=0.1) if request.audio_mode == "cached" else await lookup
        except asyncio.TimeoutError:
            cached_ai = None
    if cached_ai and cached_ai.get("full_text"):
        reply = cached_ai["full_text"]
        detected_lang, lang_code = cur_lang_name, cur_lang_code
        act = cached_ai.get("action", "conversation")
        dest_key = cached_ai.get("destination_key")
        reply = ensure_followup_question(reply, action=act, lang_code=lang_code)

        # Cache cũ có thể lưu "hồ bơi" (mặc định khi chỉ nghe thấy "chỉ đường") cho câu thực ra hỏi tiện ích khác
        # (vd nhận giọng ghi "ka ra ô kê") => dò lại theo câu hỏi + câu trả lời đã cache
        if dest_key == "infinity_pool":
            dest_key = _detect_destination_poi(request.prompt, reply, current_room, session_id=sid) or dest_key

        # Đảm bảo không bị mất destination_key hoặc eye_expression nếu cache cũ lưu None
        sc_match = None
        if not dest_key or not cached_ai.get("eye_expression"):
            from app.services.ai.scenario_service import scenario_service
            sc_match = scenario_service.match_fast_path(request.prompt, lang_code=lang_code)
            if not dest_key and sc_match and len(sc_match) >= 5:
                if sc_match[3] == "none":
                    dest_key = None
                elif isinstance(sc_match[4], dict):
                    dest_key = sc_match[4].get("destination_key")
            if not dest_key and (not sc_match or sc_match[3] != "none"):
                dest_key = _detect_destination_poi(request.prompt, reply, current_room, session_id=sid)

        cached_eye_expr = cached_ai.get("eye_expression")
        if not cached_eye_expr and sc_match and len(sc_match) >= 5 and isinstance(sc_match[4], dict):
            cached_eye_expr = sc_match[4].get("eye_expression")

        session_manager.add_turn(sid, "user", request.prompt, language=lang_code)
        session_manager.add_turn(sid, "assistant", reply, language=lang_code, intent_action=act)

        speech_audio = await tts_service.synthesize_with_details(reply, language=lang_code, cache_only=request.audio_mode == "cached")
        audio_b64, mime_type = speech_audio["audio_base64"], speech_audio["mime_type"]

        suggested = get_dynamic_suggested_prompts(
            prompt=request.prompt,
            reply=reply,
            action=act,
            destination_key=dest_key,
            lang_code=lang_code,
            age_group=request.age_group,
            gender=request.gender,
        )
        if dest_key:
            session_manager.set_active_topic(sid, topic=dest_key, destination_key=dest_key)

        return ChatResponse(
            response=reply,
            model_used="redis_cloud_cache",
            detected_language=detected_lang,
            lang_code=lang_code,
            action=act,
            session_id=sid,
            current_room_number=(verified_room if is_valid_hotel_room(verified_room) else None),
            destination_key=dest_key,
            eye_expression=cached_eye_expr,
            trigger_video_call=False,
            ticket_created=False,
            advertisement=(cached_ai.get("advertisement") if cached_ai else None),
            speech_audio=speech_audio,
            audio_base64=audio_b64,
            mime_type=mime_type or "audio/mp3",
            suggested_prompts=suggested,
        )

    # Điều phối hội thoại trực tiếp qua LangGraph Harness
    # Reset every per-turn transient output field so MemorySaver never leaks a previous turn's menu/PIN/map.
    initial_state = {
        "session_id": sid,
        "prompt": request.prompt,
        "rag_context": request.rag_context,
        "language": request.language,
        "lang_name": cur_lang_name,
        "lang_code": cur_lang_code,
        "emotion": request.emotion,
        "age_group": request.age_group,
        "gender": request.gender,
        "room_number": current_room,
        "is_room_authenticated": bool(current_room and session_manager.is_room_authenticated(sid, current_room)),
        "chat_history": history,
        "fast_path_hit": False,
        "action": None,
        "items": None,
        "catalog_match": catalog_match,
        "destination_key": None,
        "eye_expression": None,
        "trigger_video_call": False,
        "trigger_menu": None,
        "menu_prefill": None,
        "missing_room_number": False,
        "require_room_pin": False,
        "target_room_number": None,
        "pending_service_action": None,
        "pending_service_items": None,
        "status_query_type": None,
        "advertisement": None,
    }
    graph_config: RunnableConfig = {"configurable": {"thread_id": sid}}
    graph_timeout = settings.CHAT_GRAPH_TIMEOUT_SECONDS
    try:
        graph_result = await asyncio.wait_for(
            concierge_graph.ainvoke(initial_state, config=graph_config),
            timeout=graph_timeout
        )
    except asyncio.TimeoutError:
        logger.warning(f"[AIChatService] LangGraph execution exceeded {graph_timeout:.1f}s for prompt '{request.prompt[:30]}', returning timeout fallback...")
        is_en = (cur_lang_code or "").startswith("en")
        reason_text = (
            "I couldn't finish answering your question. Please try again or select a service on the screen."
            if is_en
            else "Dạ, em chưa trả lời được câu hỏi này. Quý khách vui lòng hỏi lại hoặc chọn dịch vụ trên màn hình giúp em nhé ạ."
        )
        speech_audio = await tts_service.synthesize_with_details(reason_text, language=cur_lang_code, cache_only=request.audio_mode == "cached")
        audio_b64, mime_type = speech_audio["audio_base64"], speech_audio["mime_type"]
        session_manager.add_turn(sid, "user", request.prompt, language=cur_lang_code)
        session_manager.add_turn(sid, "assistant", reason_text, language=cur_lang_code, intent_action="conversation")
        return ChatResponse(
            response=reason_text,
            model_used="chat_timeout_fallback",
            detected_language=cur_lang_name,
            lang_code=cur_lang_code,
            action="conversation",
            session_id=sid,
            current_room_number=(verified_room if is_valid_hotel_room(verified_room) else None),
            destination_key=None,
            trigger_video_call=False,
            ticket_created=False,
            advertisement=(cached_ai.get("advertisement") if cached_ai else None),
            speech_audio=speech_audio,
            audio_base64=audio_b64,
            mime_type=mime_type or "audio/mp3",
            suggested_prompts=[],
        )

    reply = graph_result.get("response", "")
    detected_lang = graph_result.get("lang_name", "Tiếng Việt")
    lang_code = graph_result.get("lang_code", "vi-VN")
    act = graph_result.get("action", "conversation")
    missing_room = bool(graph_result.get("missing_room_number", False))
    require_pin = bool(graph_result.get("require_room_pin", False))
    is_video_call = bool(
        graph_result.get("trigger_video_call")
        or act in ("concierge", "trigger_video_call", "call_reception")
    )
    trigger_menu_val = graph_result.get("trigger_menu")

    reply = ensure_followup_question(
        reply,
        action=act,
        lang_code=lang_code,
        missing_room=missing_room,
        require_pin=require_pin,
        trigger_menu=trigger_menu_val,
        trigger_video_call=is_video_call,
    )

    # Thêm lượt nói vào bộ nhớ RAM của phiên để duy trì ngữ cảnh nhiều lượt
    session_manager.add_turn(sid, "user", request.prompt, language=lang_code)
    session_manager.add_turn(sid, "assistant", reply, language=lang_code, intent_action=act)
    if act == "switch_language":
        session_manager.set_language(sid, detected_lang)

    # Không lưu số phòng chưa xác thực PIN sang các lượt sau; chỉ giữ số phòng đã xác thực trong phiên
    session_manager.clear_unverified_room(sid)
    verified_room = session_manager.get_authenticated_room(sid)
    graph_room = graph_result.get("room_number")
    if graph_room and is_valid_hotel_room(graph_room):
        current_room = graph_room
    elif "room_number" in graph_result and graph_room is None:
        current_room = None
    else:
        current_room = verified_room

    # Xử lý Intent phân loại tác vụ dịch vụ / cuộc gọi
    act = graph_result.get("action")
    items = graph_result.get("items") or request.prompt
    catalog_match = graph_result.get("catalog_match")
    is_video_call = bool(
        graph_result.get("trigger_video_call")
        or act in ("concierge", "trigger_video_call", "call_reception")
    )
    missing_room = bool(graph_result.get("missing_room_number", False))
    require_pin = bool(graph_result.get("require_room_pin", False))
    raw_target_room = graph_result.get("target_room_number")
    if raw_target_room and is_valid_hotel_room(raw_target_room):
        target_room = str(raw_target_room).strip()
    elif require_pin and current_room and is_valid_hotel_room(current_room):
        target_room = current_room
    elif "target_room_number" in graph_result and raw_target_room is None:
        target_room = None
    elif verified_room and is_valid_hotel_room(verified_room):
        target_room = verified_room
    else:
        target_room = None
    pending_act = graph_result.get("pending_service_action") or (act if require_pin or missing_room else None)
    pending_items = graph_result.get("pending_service_items") or items
    status_q_type = graph_result.get("status_query_type")
    support_session_id = None
    call_ticket_code = None

    emotion_lower = (request.emotion or "").strip().lower()
    if emotion_lower in ["unhappy", "annoyed", "angry", "upset", "frustrated", "khó chịu", "kho chiu"]:
        alert_loc = current_room or "Main Lobby Robot"
        asyncio.create_task(
            background_extract_and_create_ticket(
                request.prompt,
                alert_loc,
                "emotion_alert",
                f"Khách có biểu cảm khó chịu ({request.emotion}) khi giao tiếp với Robot: {request.prompt}",
            )
        )

    if is_video_call:
        support_session_id, call_ticket_code = await create_live_call_session(
            db, request.prompt, current_room
        )
    elif require_pin or graph_result.get("waiting_for_wakeup_time"):
        # Tạm dừng tạo ticket tự động - chờ khách bấm xác thực PIN hoặc trả lời giờ báo thức
        logger.info(f"[AIChatService] Service request '{act}' for Room {target_room} is waiting for PIN or wake-up time.")
    elif act in {
        "housekeeping", "room_service", "maintenance", "bellman",
        "restaurant", "laundry", "wake_up", "reception", "cancel_service",
    }:
        # Chỉ tạo ticket khi đã có số phòng và không cần PIN
        if not missing_room and current_room:
            if act == "maintenance":
                call_ticket_code, notice = await _submit_maintenance_for_chat(db, current_room, items, lang_code.startswith("en"), catalog_match)
                if notice:
                    reply = ensure_followup_question(notice, action=act, lang_code=lang_code)
            elif act == "bellman":
                call_ticket_code, bell_reply = await _submit_bell_for_chat(db, current_room, items, lang_code.startswith("en"), catalog_match)
                reply = ensure_followup_question(bell_reply, action=act, lang_code=lang_code)
            elif act in ("room_service", "housekeeping", "laundry", "restaurant"):
                call_ticket_code, rs_reply = await _submit_room_service_for_chat(db, current_room, act, items, lang_code.startswith("en"), catalog_match)
                reply = ensure_followup_question(rs_reply, action=act, lang_code=lang_code)
            else:
                asyncio.create_task(
                    background_extract_and_create_ticket(items, current_room, act, items)
                )
            logger.info(f"[AIChatService] Dispatched ticket creation for '{act}' (Room {current_room}): {items}")
        else:
            logger.info(f"[AIChatService] Service request '{act}' is waiting for room number from guest.")

    fast_hit_matched = graph_result.get("fast_path_hit")
    fast_action = graph_result.get("action")
    if catalog_match or (fast_hit_matched and fast_action in ("none", "current_time")):
        destination_key = None
    elif (
        act == "current_time"
        or act == "query_order_status"
        or act == "show_feedback"
        or act in ("provide_room_number", "invalid_room")
        or graph_result.get("trigger_menu")
        or act in ("open_food_menu", "open_room_service_menu", "open_maintenance_menu", "open_bellman_menu")
    ):
        destination_key = None
    else:
        destination_key = graph_result.get("destination_key") or _detect_destination_poi(request.prompt, reply, current_room, session_id=sid)
    if destination_key and act in ("conversation", "chitchat", "faq", "unknown", "none"):
        act = "show_map"
    if destination_key and destination_key.startswith("room_"):
        r_part = destination_key.replace("room_", "")
        if not is_valid_hotel_room(r_part):
            destination_key = None
    eye_expression = graph_result.get("eye_expression")

    suggested = get_dynamic_suggested_prompts(
        prompt=request.prompt,
        reply=reply,
        action=act or "conversation",
        destination_key=destination_key,
        lang_code=lang_code,
        age_group=request.age_group,
        gender=request.gender,
    )
    if destination_key:
        session_manager.set_active_topic(sid, topic=destination_key, destination_key=destination_key)

    # Lưu kết quả vào Redis Cache (bỏ qua nếu là tra cứu trạng thái, dịch vụ, số phòng, cuộc gọi video hoặc chỉ đường/bản đồ phụ thuộc session)
    if not fast_hit_matched and not catalog_match and act not in [
        "current_time",
        "show_map",
        "show_feedback",
        "trigger_video_call", "call_reception",
        "query_order_status", "open_food_menu", "open_room_service_menu",
        "open_maintenance_menu", "open_bellman_menu", "room_service",
        "housekeeping", "laundry", "maintenance", "bellman",
        "taxi", "book_taxi", "taxi_booking", "concierge",
        "restaurant", "wake_up", "reception", "cancel_service",
    ] and not is_video_call and not destination_key and not has_room_in_prompt and not is_menu_action and not is_time_sensitive:
        try:
            await redis_service.set_ai_cache(
                request.prompt,
                lang_code,
                {
                    "full_text": reply,
                    "detected_language": detected_lang,
                    "lang_code": lang_code,
                    "action": act,
                    "destination_key": destination_key,
                    "eye_expression": eye_expression,
                    "trigger_video_call": is_video_call,
                    "advertisement": graph_result.get("advertisement"),
                },
                knowledge_revision=knowledge_revision,
            )
        except Exception:
            pass

    speech_audio = await tts_service.synthesize_with_details(reply, language=lang_code, cache_only=request.audio_mode == "cached")
    audio_b64, mime_type = speech_audio["audio_base64"], speech_audio["mime_type"]

    return ChatResponse(
        response=reply,
        model_used=(
            "scenario_fast_path" if fast_hit_matched else
            "service_fsm" if graph_result.get("intent_category") == "service" else
            settings.active_llm_model
        ),
        detected_language=detected_lang,
        lang_code=lang_code,
        action=act,
        session_id=sid,
        current_room_number=(verified_room if is_valid_hotel_room(verified_room) else None),
        missing_room_number=missing_room,
        trigger_video_call=is_video_call,
        support_session_id=support_session_id,
        ticket_code=call_ticket_code,
        speech_audio=speech_audio,
        audio_base64=audio_b64,
        mime_type=mime_type or "audio/mp3",
        destination_key=destination_key,
        eye_expression=eye_expression,
        require_room_pin=require_pin,
        target_room_number=target_room,
        pending_service_action=pending_act,
        pending_service_items=pending_items,
        catalog_match=catalog_match,
        status_query_type=status_q_type,
        trigger_menu=graph_result.get("trigger_menu"),
        menu_prefill=graph_result.get("menu_prefill"),
        advertisement=graph_result.get("advertisement"),
        suggested_prompts=suggested,
    )


# Re-export generate_chat_stream for backward compatibility
from app.services.ai.ai_chat_stream import generate_chat_stream
