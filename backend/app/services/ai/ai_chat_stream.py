"""SSE streaming chat pipeline and voice ticket submission helpers."""

import asyncio
import json
import logging
from typing import AsyncGenerator

from app.api.v1.endpoints.operations.room_service_helpers import execute_create_room_service_order
from app.core.database import AsyncSessionLocal
from app.repositories.room_service_repository import RoomServiceRepository
from app.services.ai.catalog_match import resolve_catalog_request
from app.schemas.ai import ChatRequest
from app.schemas.operations import RoomServiceOrderCreate
from app.services.ai.ai_poi_detector import _detect_destination_poi
from app.services.ai.ai_suggested_prompts import get_dynamic_suggested_prompts
from app.services.ai.ai_ticket_service import (
    background_extract_and_create_ticket,
    create_bell_voice_ticket,
    create_live_call_session,
    create_maintenance_voice_ticket,
)
from app.services.ai.concierge_graph import fast_path_node, intent_router_node, retrieval_node, service_fsm_node
from app.services.ai.concierge_router_nodes import ensure_followup_question
from app.services.ai.guest_information import guest_information_reply
from app.services.ai.ollama_service import ollama_service
from app.services.ai.session_manager import (
    extract_room_number,
    is_valid_hotel_room,
    session_manager,
)
from app.services.ai.tts_service import tts_service
from app.services.ai.speech_language import select_turn_language
from app.services.ai.constants import voice_order_action
from app.services.ai.prompt_guard import screen_guest_turn
from app.services.bell_request_service import bell_request_message
from app.services.maintenance_request_service import (
    duplicate_maintenance_message,
    merged_maintenance_message,
)

logger = logging.getLogger(__name__)


async def _submit_room_service_for_chat(db, room_number: str, action: str, items: str, english: bool, catalog_match=None):
    """Persist F&B (Kitchen) or in-room services/housekeeping/laundry (Room Service) to DB before replying."""
    route = voice_order_action(action, items, catalog_match)
    is_service_req = route == "amenity_order"
    clean_items = (items or "").strip() or ("Dịch vụ buồng phòng" if is_service_req else "Đơn gọi món tại phòng")
    try:
        order_in = RoomServiceOrderCreate(
            room_number=str(room_number).strip(),
            items=(catalog_match or {}).get("lines") or [{"name": clean_items[:140], "qty": 1}],
            note=f"HCRobot Voice AI ({action}): {clean_items}",
            is_service_request=is_service_req,
            guest_name=f"Khách Phòng {str(room_number).strip()}",
        )
        repo = RoomServiceRepository(db)
        order = await execute_create_room_service_order(order_in, db, repo)
        code = getattr(order, "ticket_code", None) or getattr(order, "order_number", None) or getattr(order, "id", "")
        is_merged = bool(getattr(order, "is_merged", False))
        dept_label = "Room Service" if is_service_req else ("Kitchen" if english else "Bếp")
        if is_merged:
            msg = (
                f"Your request has been added to Room {room_number}'s open {dept_label} order (#{code})."
                if english
                else f"Dạ yêu cầu của Phòng {room_number} đã được gộp chung vào đơn {dept_label} hiện tại (#{code}) để phục vụ cùng lượt ạ."
            )
        else:
            msg = (
                f"Your request for Room {room_number} has been saved and sent to {dept_label} (ticket #{code})."
                if english
                else f"Dạ yêu cầu của Phòng {room_number} đã được ghi nhận và chuyển tới bộ phận {dept_label}, mã #{code} ạ."
            )
        return code, msg
    except Exception as exc:
        await db.rollback()
        if getattr(exc, "detail", None) == {"code": "catalog_changed"}:
            return None, ("The menu has changed. No order was sent. Please select again." if english else
                          "Danh mục đã thay đổi. Đơn chưa được gửi. Quý khách vui lòng chọn lại ạ.")
        logger.exception("[AIChatService] Room service / kitchen voice request was not saved")
        return None, (
            "I couldn't save your request right now. Please try again or order directly on the menu."
            if english
            else "Dạ em chưa lưu được yêu cầu vào hệ thống. Quý khách vui lòng thử lại hoặc chọn trực tiếp trên menu giúp em nhé ạ."
        )


async def _submit_maintenance_for_chat(db, room_number, items, english, catalog_match=None):
    try:
        code, created, merged = await create_maintenance_voice_ticket(db, room_number, items, (catalog_match or {}).get("id"))
        if merged:
            return code, merged_maintenance_message(code, english)
        return code, None if created else duplicate_maintenance_message(code, english)
    except Exception:
        await db.rollback()
        logger.exception("[AIChatService] Maintenance request was not saved")
        return None, (
            "I couldn't submit your maintenance request. Please try again."
            if english else "Em chưa gửi được yêu cầu bảo trì. Quý khách vui lòng thử lại."
        )


async def _submit_bell_for_chat(db, room_number, items, english, catalog_match=None):
    """Create the Bellman ticket before replying, so the guest hears the real ticket code."""
    try:
        request, created = await create_bell_voice_ticket(db, room_number, items, (catalog_match or {}).get("code"))
        if (request.extra_data or {}).get("request_type") == "lost_found":
            msg = (
                f"Your lost & found report for Room {room_number} has been sent to Bell Services (ticket #{request.ticket_code}). Our team is checking and will contact you shortly."
                if english else
                f"Dạ Rora đã tiếp nhận báo cáo đồ thất lạc của Phòng {room_number} và chuyển tới bộ phận Hành lý, mã phiếu #{request.ticket_code}. Nhân viên đang kiểm tra và sẽ liên hệ quý khách ngay ạ."
            )
            return request.ticket_code, msg
        return request.ticket_code, bell_request_message(request, created, english)
    except Exception:
        await db.rollback()
        logger.exception("[AIChatService] Bellman request was not saved")
        return None, (
            "I couldn't submit your luggage request. Please try again."
            if english else "Em chưa gửi được yêu cầu hành lý. Quý khách vui lòng thử lại."
        )


async def generate_chat_stream(request: ChatRequest) -> AsyncGenerator[str, None]:
    """
    Streaming tokens trực tiếp từ LangGraph Harness & Ollama LLM về client qua Server-Sent Events (SSE).
    Tích hợp Fast-Path (<1ms) và Service FSM (<2ms) kết hợp duy trì bộ nhớ đa lượt Session Memory.
    """
    try:
        sid = request.session_id or "default_session"
        turn_name, turn_code = select_turn_language(request.prompt, request.language, request.preferred_language or session_manager.get_language(sid))
        request = request.model_copy(update={"language": turn_name})

        # 0. Instant ACK (< 5ms)
        yield f"data: {json.dumps({'event': 'ack', 'status': 'connected'}, ensure_ascii=False)}\n\n"

        information = screen_guest_turn(request.prompt, sid, turn_name, turn_code)
        if information is None:
            session_manager.set_language(sid, turn_name)
            pending_before_info = session_manager.get_pending_intent(sid)
            if pending_before_info:
                session_manager.get_session(sid).pop("sightseeing_taxi_offer", None)
            else:
                information = await guest_information_reply(request, sid, turn_name, turn_code)
        if information:
            yield f"data: {json.dumps({'event': 'token', 'token': information.response}, ensure_ascii=False)}\n\n"
            result = information.model_dump(mode="json", exclude_none=True)
            result.update(event="done", full_text=information.response)
            yield f"data: {json.dumps(result, ensure_ascii=False)}\n\n"
            return
        extracted_from_prompt = extract_room_number(request.prompt)
        history = session_manager.get_history(sid)
        async with AsyncSessionLocal() as db:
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

        # 1. KIỂM TRA HARNESS: UNIFIED FAST-PATH (< 1ms, dùng chung fast_path_node với /chat)
        fast_state = await fast_path_node({
            "catalog_match": catalog_match,
            "session_id": sid,
            "prompt": request.prompt,
            "rag_context": request.rag_context,
            "language": request.language,
            "lang_name": turn_name,
            "lang_code": turn_code,
            "room_number": current_room,
            "is_room_authenticated": bool(current_room and session_manager.is_room_authenticated(sid, current_room)),
        })
        if fast_state.get("fast_path_hit"):
            reply = fast_state.get("response", "")
            lang_code = fast_state.get("lang_code", turn_code)
            act_type = fast_state.get("action") or "fast_path"
            trigger_menu_val = fast_state.get("trigger_menu")
            is_vc = bool(fast_state.get("trigger_video_call") or act_type in ("trigger_video_call", "call_reception", "concierge"))
            stream_support_session_id = None
            stream_call_ticket_code = None
            if is_vc:
                async with AsyncSessionLocal() as call_db:
                    stream_support_session_id, stream_call_ticket_code = await create_live_call_session(
                        call_db, request.prompt, current_room
                    )
            reply = ensure_followup_question(
                reply,
                action=act_type,
                lang_code=lang_code,
                trigger_menu=trigger_menu_val,
                trigger_video_call=is_vc,
            )
            dest_key = fast_state.get("destination_key")
            eye_expr = fast_state.get("eye_expression")
            if (
                not dest_key
                and act_type not in ("none", "current_time", "show_feedback", "open_food_menu", "open_room_service_menu", "open_maintenance_menu", "open_bellman_menu")
                and not trigger_menu_val
            ):
                dest_key = _detect_destination_poi(request.prompt, reply, current_room, session_id=sid)
            logger.info(f"[AIChatStream Fast-Path] Trả lời tức thì <1ms cho: '{request.prompt[:30]}' (action: {act_type}, dest: {dest_key})")

            words = reply.split(" ")
            for i, w in enumerate(words):
                token_piece = w + (" " if i < len(words) - 1 else "")
                yield f"data: {json.dumps({'event': 'token', 'token': token_piece}, ensure_ascii=False)}\n\n"
                await asyncio.sleep(0.008)

            session_manager.add_turn(sid, "user", request.prompt, language=lang_code)
            session_manager.add_turn(sid, "assistant", reply, language=lang_code, intent_action=act_type)
            suggested = get_dynamic_suggested_prompts(
                prompt=request.prompt,
                reply=reply,
                action=act_type,
                destination_key=dest_key,
                lang_code=lang_code,
                age_group=request.age_group,
                gender=request.gender,
            )
            if dest_key:
                session_manager.set_active_topic(sid, topic=dest_key, destination_key=dest_key)

            try:
                audio_b64, mime_type, _ = await asyncio.wait_for(
                    tts_service.synthesize(reply, provider="edge", language=lang_code, timeout=10.0),
                    timeout=10.5
                )
            except Exception:
                audio_b64, mime_type = None, "audio/mp3"

            done_payload = {
                "event": "done",
                "full_text": reply,
                "lang_code": lang_code,
                "room_number": verified_room if is_valid_hotel_room(verified_room) else None,
                "target_room_number": fast_state.get("target_room_number"),
                "action": act_type,
                "destination_key": dest_key,
                "eye_expression": eye_expr,
                "trigger_menu": trigger_menu_val,
                "trigger_video_call": is_vc,
                "support_session_id": stream_support_session_id,
                "ticket_code": stream_call_ticket_code,
                "advertisement": fast_state.get("advertisement"),
                "suggested_prompts": suggested,
                "audio_base64": audio_b64,
                "mime_type": mime_type or "audio/mp3",
            }
            yield f"data: {json.dumps(done_payload, ensure_ascii=False)}\n\n"
            return

        # 2. KIỂM TRA HARNESS: INTENT ROUTER & SERVICE FSM (< 2ms)
        router_state = await intent_router_node({
            "catalog_match": catalog_match,
            "prompt": request.prompt,
            "room_number": current_room,
            "session_id": sid,
        })
        category = router_state.get("intent_category", "chitchat")
        action = router_state.get("action", "conversation")

        if category == "service":
            effective_room = router_state.get("room_number") or current_room
            if effective_room and is_valid_hotel_room(effective_room):
                current_room = effective_room

            catalog_match = router_state.get("catalog_match")
            fsm_state = await service_fsm_node({
                "catalog_match": catalog_match,
                "action": action,
                "prompt": request.prompt,
                "session_id": sid,
                "is_room_authenticated": session_manager.is_room_authenticated(sid, effective_room),
                "room_number": effective_room,
                "items": router_state.get("items"),
                "lang_code": "en-US" if request.language and "en" in request.language.lower() else "vi-VN",
            })

            fsm_reply = fsm_state.get("response", "")
            is_call = bool(fsm_state.get("trigger_video_call") or action == "concierge")
            missing_room = bool(fsm_state.get("missing_room_number", False))
            waiting_wakeup_time = bool(fsm_state.get("waiting_for_wakeup_time", False))
            fsm_items = router_state.get("items") or request.prompt

            # CHỈ TẠO TICKET KHI ĐÃ CÓ ĐẦY ĐỦ SỐ PHÒNG (VÀ ĐÃ CÓ GIỜ BÁO THỨC NẾU LÀ WAKE_UP)
            ticket_code = None
            fsm_action = fsm_state.get("action") or action  # e.g. the FSM opened a menu instead
            if not is_call and not missing_room and not waiting_wakeup_time and not fsm_state.get("require_room_pin") and effective_room and fsm_action in {
                "housekeeping", "room_service", "maintenance", "bellman",
                "restaurant", "laundry", "wake_up", "reception", "cancel_service",
            }:
                if action == "maintenance":
                    async with AsyncSessionLocal() as ticket_db:
                        ticket_code, notice = await _submit_maintenance_for_chat(
                            ticket_db, effective_room, fsm_items, bool(request.language and "en" in request.language.lower()), catalog_match,
                        )
                    if notice:
                        fsm_reply = notice
                elif action == "bellman":
                    async with AsyncSessionLocal() as ticket_db:
                        ticket_code, fsm_reply = await _submit_bell_for_chat(
                            ticket_db, effective_room, fsm_items, bool(request.language and "en" in request.language.lower()), catalog_match,
                        )
                elif action in ("room_service", "housekeeping", "laundry", "restaurant"):
                    async with AsyncSessionLocal() as ticket_db:
                        ticket_code, fsm_reply = await _submit_room_service_for_chat(
                            ticket_db, effective_room, action, fsm_items, bool(request.language and "en" in request.language.lower()), catalog_match,
                        )
                else:
                    asyncio.create_task(
                        background_extract_and_create_ticket(fsm_items, effective_room, action, fsm_items)
                    )
                logger.info(f"[AIChatStream] Dispatched ticket creation for '{action}' (Room {effective_room}): {fsm_items}")

            final_lang_code = turn_code
            fsm_reply = ensure_followup_question(
                fsm_reply,
                action=fsm_action,
                lang_code=final_lang_code,
                missing_room=missing_room,
                require_pin=bool(fsm_state.get("require_room_pin")),
                trigger_menu=fsm_state.get("trigger_menu"),
                trigger_video_call=is_call,
            )

            logger.info(f"[AIChatStream FSM] Trả lời FSM tức thì <2ms cho action: '{action}'")

            words = fsm_reply.split(" ")
            for i, w in enumerate(words):
                token_piece = w + (" " if i < len(words) - 1 else "")
                yield f"data: {json.dumps({'event': 'token', 'token': token_piece}, ensure_ascii=False)}\n\n"
                await asyncio.sleep(0.008)

            session_manager.add_turn(sid, "user", request.prompt, language=final_lang_code)
            session_manager.add_turn(sid, "assistant", fsm_reply, language=final_lang_code, intent_action=fsm_action)

            session_manager.clear_unverified_room(sid)
            verified_room = session_manager.get_authenticated_room(sid)
            response_room = fsm_state.get("room_number")
            valid_response_room = (
                response_room if is_valid_hotel_room(response_room)
                else (verified_room if is_valid_hotel_room(verified_room) else None)
            )
            done_payload = {
                "event": "done",
                "full_text": fsm_reply,
                "ticket_code": ticket_code,
                "require_room_pin": bool(fsm_state.get("require_room_pin")),
                "target_room_number": fsm_state.get("target_room_number"),
                "pending_service_action": fsm_state.get("pending_service_action"),
                "pending_service_items": fsm_state.get("pending_service_items"),
                "catalog_match": catalog_match,
                "lang_code": final_lang_code,
                "room_number": valid_response_room,
                "missing_room_number": missing_room,
                "waiting_for_wakeup_time": waiting_wakeup_time,
                "action": fsm_action,
                "destination_key": fsm_state.get("destination_key"),
                "trigger_menu": fsm_state.get("trigger_menu"),
                "menu_prefill": fsm_state.get("menu_prefill"),
                "trigger_video_call": is_call,
            }
            yield f"data: {json.dumps(done_payload, ensure_ascii=False)}\n\n"
            return

        # 3. TRUY VẤN VÀ CẮT GỌT RAG CONTEXT TỪ KNOWLEDGE BASE CHO CÂU HỎI FAQ
        rag_context = request.rag_context
        if category == "faq" and not rag_context and len(request.prompt.strip()) > 3:
            try:
                retrieval_res = await retrieval_node({
                    "prompt": request.prompt,
                    "lang_code": turn_code,
                    "language": turn_name,
                })
                rag_context = retrieval_res.get("rag_context", "")
            except Exception as ex_rag:
                logger.warning(f"[AIChatStream] Retrieval error: {ex_rag}")

        # 4. TRÒ CHUYỆN TỰ DO: STREAM TOKENS TỪ LLM (truyền "" khi bỏ qua RAG để tránh query lại ChromaDB)
        full_text = ""
        async for token in ollama_service.generate_response_stream(
            prompt=request.prompt,
            rag_context=rag_context if rag_context is not None else "",
            language=request.language,
            emotion=request.emotion,
            chat_history=history,
            stored_room_number=current_room,
            age_group=request.age_group,
            gender=request.gender,
            allow_fast_path=False,
        ):
            full_text += token
            yield f"data: {json.dumps({'event': 'token', 'token': token}, ensure_ascii=False)}\n\n"

        final_lang_code = turn_code
        base_trimmed = full_text.strip()
        updated_full = ensure_followup_question(base_trimmed, action="conversation", lang_code=final_lang_code)
        if len(updated_full) > len(base_trimmed):
            extra_followup = updated_full[len(base_trimmed):]
            full_text = updated_full
            yield f"data: {json.dumps({'event': 'token', 'token': extra_followup}, ensure_ascii=False)}\n\n"

        session_manager.add_turn(sid, "user", request.prompt, language=final_lang_code)
        session_manager.add_turn(sid, "assistant", full_text, language=final_lang_code, intent_action="conversation")

        dest_key = _detect_destination_poi(request.prompt, full_text, current_room, session_id=sid)
        suggested = get_dynamic_suggested_prompts(
            prompt=request.prompt,
            reply=full_text,
            action="conversation",
            destination_key=dest_key,
            lang_code=final_lang_code,
            age_group=request.age_group,
            gender=request.gender,
        )
        if dest_key:
            session_manager.set_active_topic(sid, topic=dest_key, destination_key=dest_key)

        done_payload = {
            "event": "done",
            "full_text": full_text,
            "lang_code": final_lang_code,
            "room_number": current_room,
            "action": "conversation",
            "destination_key": dest_key,
            "suggested_prompts": suggested,
        }
        yield f"data: {json.dumps(done_payload, ensure_ascii=False)}\n\n"
    except Exception as e:
        logger.error(f"[AIChatStream Error] {e}")
        yield f"data: {json.dumps({'event': 'error', 'message': str(e)}, ensure_ascii=False)}\n\n"
