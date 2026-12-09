"""
Concierge Graph: LangGraph-powered Agent Harness for HCRobot Concierge.
Quản lý luồng xử lý tinh gọn (Fast-Path -> Direct Conversational Generator).
Đã gỡ bỏ hoàn toàn RAG (ChromaDB/BGE-M3) và bộ định tuyến bóc tách vé dịch vụ (Ticket Dispatching).
"""

import logging
import re
from typing import Any, Dict, cast

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.graph.state import CompiledStateGraph

from app.services.ai.concierge_order_status import query_room_order_status_db
from app.services.ai.concierge_router_nodes import (
    ConciergeState,
    fast_path_node,
    intent_router_node,
    reject_if_room_not_checked_in,
)
from app.services.ai.concierge_status_formatter import handle_order_status_inquiry
from app.services.ai.constants import (
    BELLMAN_MENU_TRIGGER_KEYWORDS,
    MAINTENANCE_MENU_TRIGGER_KEYWORDS,
    contains_keyword,
    get_room_pin_prompt,
    is_lost_found_text,
)
from app.services.ai.ollama_service import ollama_service
from app.services.ai.session_manager import (
    format_invalid_room_reply,
    is_valid_hotel_room,
    session_manager,
)
from app.services.bell_request_service import classify_bell_request

logger = logging.getLogger(__name__)

__all__ = [
    "ConciergeState",
    "fast_path_node",
    "intent_router_node",
    "retrieval_node",
    "query_room_order_status_db",
    "handle_order_status_inquiry",
    "service_fsm_node",
    "generator_node",
    "route_after_fast_path",
    "route_after_intent",
    "build_concierge_graph",
    "concierge_graph",
]


async def retrieval_node(state: ConciergeState) -> Dict[str, Any]:
    """
    Node 3: Context Retrieval & Pruning (Tối ưu hóa Context cho LLM).
    Truy vấn ChromaDB Vector Store lấy ngữ cảnh tri thức phù hợp nhất bằng Hybrid Search.
    """
    # Nếu client đã gửi kèm rag_context sẵn thì giữ nguyên
    existing_ctx = state.get("rag_context")
    if existing_ctx:
        return {"rag_context": existing_ctx}

    prompt = state.get("prompt", "")
    rag_context = ""
    try:
        from app.services.rag.chroma import query_rag_context
        rag_context = await query_rag_context(
            prompt, n_results=2, language=state.get("lang_code") or state.get("language") or "en-US"
        )
        if rag_context:
            logger.info(f"[Harness Retrieval] Retrieved {len(rag_context)} chars of RAG context via Hybrid Search.")
    except Exception as ex:
        logger.warning(f"[Harness Retrieval Warning] Không thể truy vấn ChromaDB: {ex}")

    return {"rag_context": rag_context}


async def service_fsm_node(state: ConciergeState) -> Dict[str, Any]:
    """
    Node 4: Service FSM (Finite State Machine Slot-Filling).
    Xử lý nghiệp vụ yêu cầu dịch vụ khách sạn. Kiểm tra ràng buộc số phòng.
    """
    session_id = state.get("session_id") or "default_session"
    action = state.get("action") or "room_service"
    if action in ("book_taxi", "taxi_booking"):
        action = "taxi"
    current_room = state.get("room_number") or session_manager.get_authenticated_room(session_id)
    items = state.get("items") or "dịch vụ"
    lang_code = state.get("lang_code", "vi-VN")

    is_en = (lang_code == "en-US")
    is_room_auth = bool(
        current_room
        and (state.get("is_room_authenticated") or session_manager.is_room_authenticated(session_id, current_room))
    )

    async def _reject_if_room_not_checked_in():
        return await reject_if_room_not_checked_in(
            session_id=session_id,
            room_number=current_room,
            is_room_authenticated=is_room_auth,
            lang_code=lang_code,
        )

    # Chặn tuyệt đối nếu số phòng không tồn tại trong hệ thống (trước mọi nhánh mở menu/tạo ticket)
    if action == "invalid_room" or (current_room and not is_valid_hotel_room(current_room)):
        invalid_room = str(current_room or "").strip()
        logger.info(f"[ConciergeGraph FSM] Blocked non-existent room '{invalid_room}' for action '{action}' in session '{session_id}'")
        return {
            "missing_room_number": False,
            "room_number": None,
            "target_room_number": None,
            "action": "conversation",
            "trigger_menu": None,
            "trigger_video_call": False,
            "destination_key": None,
            "require_room_pin": False,
            "pending_service_action": None,
            "pending_service_items": None,
            "status_query_type": None,
            "response": format_invalid_room_reply(invalid_room, is_en=is_en),
        }

    # Trường hợp 1: Khách yêu cầu Live Video Call với Concierge / Nhân viên
    if action == "concierge":
        effective_room = current_room or "Main Lobby Robot"
        if lang_code == "en-US":
            call_reply = "Certainly! I am connecting you to a live Concierge specialist via video call right away, please hold on for a moment!"
        else:
            call_reply = "Dạ em đang kết nối cuộc gọi video trực tiếp tới nhân viên Concierge cho quý khách ngay đây ạ, quý khách vui lòng đợi trong giây lát!"

        return {
            "missing_room_number": False,
            "room_number": effective_room,
            "response": call_reply,
            "trigger_video_call": True,
        }


    # Trường hợp 2: Khách hỏi kiểm tra tiến độ / trạng thái món hoặc dịch vụ (KHÔNG CẦN PIN, KHÔNG MỞ MAP)
    if action == "query_order_status":
        return await handle_order_status_inquiry(
            state=state,
            session_id=session_id,
            current_room=current_room,
            items=items,
            lang_code=lang_code,
            is_en=is_en,
        )

    # 3. Kiểm tra yêu cầu mở menu / danh mục Báo hỏng & Sửa chữa kỹ thuật (Maintenance & Repair Menu)
    user_p_text = (state.get("prompt") or state.get("current_query") or "").lower()
    is_general_mnt_menu_request = contains_keyword(user_p_text, MAINTENANCE_MENU_TRIGGER_KEYWORDS) or \
                                  (action == "maintenance" and contains_keyword((items or "").lower(), MAINTENANCE_MENU_TRIGGER_KEYWORDS))

    if action == "maintenance" and is_general_mnt_menu_request:
        not_checked_in_resp = await _reject_if_room_not_checked_in()
        if not_checked_in_resp:
            return not_checked_in_resp
        session_manager.clear_pending_intent(session_id)
        if lang_code == "en-US":
            mnt_reply = f"Certainly! I have opened our Maintenance & Repair menu on screen{f' for Room {current_room}' if current_room else ''}. Please select the issue you are experiencing or track your repair progress!"
        else:
            mnt_reply = f"Dạ em đã mở danh mục Báo hỏng & Sửa chữa trên màn hình{f' cho Phòng {current_room}' if current_room else ''} rồi ạ. Quý khách chạm chọn sự cố hoặc tra cứu tiến độ nhé ạ!"
        return {
            "missing_room_number": False,
            "room_number": current_room,
            "target_room_number": current_room,
            "response": mnt_reply,
            "trigger_menu": "maintenance",
            "action": "open_maintenance_menu",
            "require_room_pin": False,
        }

    # 3b. Bellman: a generic luggage request ("tôi cần hỗ trợ hành lý") or an unknown room opens the
    # touch menu, where the guest picks the service and verifies the room with PIN. A specific
    # request for a known room ("mang hành lý lên phòng") falls through and becomes a ticket.
    bell_text = user_p_text or (items or "").lower()  # the stream endpoint passes only "items"
    if action == "bellman" and not is_lost_found_text(bell_text) and (
        not current_room
        or any(k in bell_text for k in BELLMAN_MENU_TRIGGER_KEYWORDS)
        or not classify_bell_request(bell_text)
    ):
        not_checked_in_resp = await _reject_if_room_not_checked_in()
        if not_checked_in_resp:
            return not_checked_in_resp
        session_manager.clear_pending_intent(session_id)  # The menu collects the room itself.
        room_part_en = f" for Room {current_room}" if current_room else ""
        room_part_vi = f" cho Phòng {current_room}" if current_room else ""
        bell_reply = (
            f"I have opened the Luggage & Bell Services menu{room_part_en}. Please choose the service you need."
            if lang_code == "en-US" else
            f"Dạ em đã mở danh mục Hỗ trợ Hành lý{room_part_vi} trên màn hình. Quý khách chạm chọn dịch vụ cần hỗ trợ nhé ạ!"
        )
        return {
            "missing_room_number": False,
            "room_number": current_room,
            "target_room_number": current_room,
            "response": bell_reply,
            "trigger_menu": "bellman",
            "action": "open_bellman_menu",
            "require_room_pin": False,
        }

    # 3c. Lost & Found: authenticated in-house guests submit immediately; unauthenticated,
    # checked-out, or lobby visitors open the dual-mode Lost & Found drawer (no room PIN required).
    raw_prompt_lf = state.get("prompt") or ""
    lf_text = f"{items or ''} {raw_prompt_lf}".strip()
    is_checked_out_mention = bool(re.search(
        r"\b(?:trả phòng|tra phong|đã trả|da tra|vừa trả|vua tra|checked[\s-]?out|check[\s-]?out|already left|left the hotel)\b",
        lf_text,
        re.IGNORECASE,
    ))
    if action == "bellman" and is_lost_found_text(lf_text):
        if is_room_auth and current_room and not is_checked_out_mention:
            pass
        else:
            session_manager.clear_pending_intent(session_id)
            prefill: Dict[str, Any] = {
                "group": "lost_found",
                "service_key": "lost_found",
                "note": raw_prompt_lf.strip() or (items or "").strip(),
            }
            if current_room:
                room_check_lf = await query_room_order_status_db(current_room, is_en=is_en)
                is_still_occupied = bool(room_check_lf.get("is_occupied")) and not is_checked_out_mention
                if is_still_occupied:
                    prefill["guest_status"] = "in_house"
                    prefill["room_number"] = current_room
                    lf_reply = (
                        f"I'm sorry to hear you lost an item! I've opened the Lost & Found form on screen for Room {current_room} — please confirm the details so our Bell team can search right away."
                        if is_en
                        else f"Dạ em rất tiếc khi nghe tin quý khách bị thất lạc đồ! Em đã mở mục Báo đồ thất lạc cho Phòng {current_room} trên màn hình — quý khách xác nhận nhanh thông tin để bộ phận Hành lý hỗ trợ tìm ngay ạ."
                    )
                else:
                    session_manager.discard_unverified_room(session_id, current_room)
                    prefill["guest_status"] = "checked_out"
                    prefill["former_room"] = current_room
                    lf_reply = (
                        f"I'm sorry to hear you lost an item! I've opened the Lost & Found form with previous Room {current_room} pre-filled — please enter your name and phone or email so our Bell team and Front Desk can search and contact you right away."
                        if is_en
                        else f"Dạ em rất tiếc khi nghe tin quý khách bị thất lạc đồ! Em đã mở mục Báo đồ thất lạc với thông tin phòng đã ở {current_room} — quý khách vui lòng nhập tên và số điện thoại hoặc email để bộ phận Hành lý và Lễ tân tìm kiếm và liên hệ ngay ạ."
                    )
            else:
                if is_checked_out_mention:
                    prefill["guest_status"] = "checked_out"
                lf_reply = (
                    "I'm sorry to hear you lost an item! I've opened the Lost & Found form on screen — whether you're currently staying or have already checked out, please fill in your details so our Bell team can search right away."
                    if is_en
                    else "Dạ em rất tiếc khi nghe tin quý khách bị thất lạc đồ! Em đã mở mục Báo đồ thất lạc trên màn hình — dù quý khách đang lưu trú hay đã trả phòng đều có thể điền nhanh thông tin để bộ phận Hành lý hỗ trợ tìm ngay ạ."
                )
            return {
                "missing_room_number": False,
                "room_number": current_room if prefill.get("guest_status") == "in_house" else None,
                "target_room_number": current_room if prefill.get("guest_status") == "in_house" else None,
                "response": lf_reply,
                "trigger_menu": "bellman",
                "menu_prefill": prefill,
                "action": "open_bellman_menu",
                "require_room_pin": False,
            }

    # Trường hợp 3: Khách chỉ cung cấp/giới thiệu số phòng (không có yêu cầu dịch vụ cụ thể)
    if action == "provide_room_number":
        # Kiểm tra check-in ngay khi khách giới thiệu phòng
        room_check = await query_room_order_status_db(current_room or "", is_en=is_en)
        if not room_check.get("is_occupied"):
            if current_room:
                session_manager.discard_unverified_room(session_id, current_room)
            session_manager.clear_pending_intent(session_id)
            return {
                "missing_room_number": False,
                "room_number": None,
                "target_room_number": None,
                "action": "show_map",
                "require_room_pin": False,
                "pending_service_action": None,
                "pending_service_items": None,
                "trigger_menu": None,
                "trigger_video_call": False,
                "response": room_check.get("message", "Phòng chưa check-in. Quý khách vui lòng qua quầy lễ tân ạ."),
                "destination_key": room_check.get("destination_key", "front_desk"),
            }

        if is_en:
            intro_reply = f"Hello guest from Room {current_room}! Rora has remembered your room number. How may I assist you today?"
        else:
            intro_reply = f"Dạ Rora xin chào quý khách ở Phòng {current_room} ạ! Rora đã ghi nhớ số phòng của quý khách rồi ạ. Em có thể hỗ trợ dịch vụ gì cho quý khách ạ?"

        return {
            "missing_room_number": False,
            "room_number": current_room,
            "response": intro_reply,
        }

    # Kiểm tra yêu cầu báo thức nhưng khách chưa nêu giờ cụ thể -> Hỏi giờ báo thức trước khi hỏi phòng / mã PIN
    raw_prompt = state.get("prompt") or ""
    if action == "wake_up":
        from app.services.ai.concierge_router_nodes import extract_wakeup_time
        has_wakeup_time = extract_wakeup_time(items or "") or extract_wakeup_time(raw_prompt)
        if not has_wakeup_time:
            ask_time_reply = (
                "What time would you like me to schedule your wake-up call?"
                if is_en
                else "Dạ quý khách muốn đặt báo thức lúc mấy giờ ạ?"
            )
            return {
                "missing_room_number": False,
                "require_room_pin": False,
                "waiting_for_wakeup_time": True,
                "room_number": current_room,
                "action": "wake_up",
                "trigger_video_call": False,
                "response": ask_time_reply,
            }

    # Kiểm tra yêu cầu mở menu thực đơn món ăn / ẩm thực nhà bếp (Food & Dining Menu) trước khi bắt buộc số phòng
    is_general_food_menu_request = any(k in f"{items or ''} {raw_prompt}".lower() for k in [
        "thực đơn", "thuc don", "menu món", "menu do an", "menu đồ ăn",
        "đặt món", "dat mon", "gọi món", "goi mon", "chọn món", "chon mon",
        "món ăn", "mon an", "đồ ăn", "do an", "menu ẩm thực", "menu nhà bếp", "dining menu",
        "food menu", "order food", "can i order food", "want to order food", "in-room dining",
        "in room dining", "order meal", "order meals", "order dishes", "show menu", "open food menu"
    ])
    if action == "room_service" and is_general_food_menu_request:
        not_checked_in_resp = await _reject_if_room_not_checked_in()
        if not_checked_in_resp:
            return not_checked_in_resp
        if is_en:
            food_reply = f"Certainly! I have opened our In-Room Dining Menu on screen{' for Room ' + current_room if current_room else ''}. Please browse and choose your favorite dishes and drinks!"
        else:
            food_reply = f"Dạ em đã mở Thực đơn chọn món trên màn hình{' cho Phòng ' + current_room if current_room else ''} rồi ạ. Quý khách chạm chọn món ăn và đồ uống yêu thích nhé ạ!"
        return {
            "missing_room_number": False,
            "room_number": current_room,
            "target_room_number": current_room,
            "response": food_reply,
            "trigger_menu": "food_menu",
            "action": "open_food_menu",
            "require_room_pin": False,
        }

    # Kiểm tra yêu cầu mở menu / tiện ích & dịch vụ buồng phòng tổng quát (Room Service & Amenities) trước khi bắt buộc số phòng (giống Kitchen)
    is_general_svc_menu_request = any(k in f"{items or ''} {raw_prompt}".lower() for k in [
        "đặt dịch vụ", "dat dich vu", "dịch vụ lên phòng", "dich vu len phong",
        "đặt thêm dịch vụ", "dat them dich vu", "thêm dịch vụ", "them dich vu",
        "dịch vụ phòng", "dich vu phong", "tiện ích phòng", "tien ich phong", "room service"
    ])
    if action in ["room_service", "housekeeping", "laundry"] and is_general_svc_menu_request:
        not_checked_in_resp = await _reject_if_room_not_checked_in()
        if not_checked_in_resp:
            return not_checked_in_resp
        if is_en:
            svc_reply = f"Certainly! I have opened our Room Service menu on screen{' for Room ' + current_room if current_room else ''}. Please browse and choose your favorite items!"
        else:
            svc_reply = f"Dạ em đã mở danh mục Dịch vụ phòng trên màn hình{' cho Phòng ' + current_room if current_room else ''} rồi ạ. Quý khách chạm chọn khăn tắm, massage spa hoặc giặt ủi nhé ạ!"
        return {
            "missing_room_number": False,
            "room_number": current_room,
            "target_room_number": current_room,
            "response": svc_reply,
            "trigger_menu": "room_service",
            "action": "open_room_service_menu",
            "require_room_pin": False,
        }

    # Trường hợp 4: Yêu cầu dịch vụ liên quan phòng nhưng CHƯA CÓ SỐ PHÒNG -> Bắt buộc hỏi khách số phòng!
    if not current_room:
        if action == "maintenance":
            session_manager.clear_pending_intent(session_id)
            if is_en:
                mnt_ask_reply = "I have opened the Maintenance & Repair menu on screen for you. Please select the issue you are experiencing and enter your room number!"
            else:
                mnt_ask_reply = "Dạ em đã mở danh mục Báo hỏng & Sửa chữa trên màn hình rồi ạ. Quý khách vui lòng chạm chọn sự cố và nhập số phòng của mình nhé ạ!"
            return {
                "missing_room_number": True,
                "room_number": None,
                "target_room_number": None,
                "response": mnt_ask_reply,
                "trigger_menu": "maintenance",
                "action": "open_maintenance_menu",
                "require_room_pin": False,
            }

        if is_en:
            action_en_map = {
                "room_service": "room service and dining",
                "housekeeping": "housekeeping services",
                "bellman": "luggage assistance",
                "maintenance": "maintenance support",
                "restaurant": "restaurant reservation",
                "taxi": "taxi booking",
                "reception": "front desk services",
                "laundry": "laundry and dry cleaning services",
                "wake_up": "wake-up call scheduling",
                "cancel_service": "cancelling your request",
            }
            action_en = (
                "lost and found item report"
                if (action == "bellman" and is_lost_found_text(f"{items or ''} {raw_prompt}"))
                else action_en_map.get(action, "this service")
            )
            ask_reply = f"Certainly! I would be glad to help you with {action_en}. Could you please let me know your room number?"
        else:
            action_vn_map = {
                "room_service": "đồ ăn, thức uống và phục vụ phòng",
                "housekeeping": "dọn phòng và tiện ích buồng phòng",
                "bellman": "dịch vụ hành lý",
                "maintenance": "bộ phận kỹ thuật sửa chữa",
                "restaurant": "đặt bàn nhà hàng",
                "taxi": "đặt xe taxi và di chuyển",
                "reception": "dịch vụ lễ tân tiền sảnh",
                "laundry": "dịch vụ giặt ủi buồng phòng",
                "wake_up": "đặt lịch báo thức",
                "cancel_service": "hủy yêu cầu dịch vụ",
            }
            action_vn = (
                "báo cáo và tìm kiếm đồ thất lạc"
                if (action == "bellman" and is_lost_found_text(f"{items or ''} {raw_prompt}"))
                else action_vn_map.get(action, "dịch vụ")
            )
            ask_reply = f"Dạ em sẽ hỗ trợ {action_vn} cho quý khách ngay ạ! Quý khách vui lòng cho em xin số phòng của mình là bao nhiêu ạ?"

        return {
            "missing_room_number": True,
            "action": action,
            "trigger_video_call": False,
            "room_number": None,
            "response": ask_reply,
        }

    # 1. Kiểm tra yêu cầu mở menu thực đơn món ăn / ẩm thực nhà bếp (Food & Dining Menu)
    is_general_food_menu_request = any(k in (items or "").lower() for k in [
        "thực đơn", "thuc don", "menu món", "menu do an", "menu đồ ăn",
        "đặt món", "dat mon", "gọi món", "goi mon", "chọn món", "chon mon",
        "món ăn", "mon an", "đồ ăn", "do an", "menu ẩm thực", "menu nhà bếp", "dining menu"
    ])
    if action == "room_service" and is_general_food_menu_request:
        not_checked_in_resp = await _reject_if_room_not_checked_in()
        if not_checked_in_resp:
            return not_checked_in_resp
        if lang_code == "en-US":
            food_reply = f"Certainly! I have opened our In-Room Dining Menu on screen for Room {current_room}. Please browse and choose your favorite dishes and drinks!"
        else:
            food_reply = f"Dạ em đã mở Thực đơn chọn món trên màn hình cho Phòng {current_room} rồi ạ. Quý khách chạm chọn món ăn và đồ uống yêu thích nhé ạ!"
        return {
            "missing_room_number": False,
            "room_number": current_room,
            "target_room_number": current_room,
            "response": food_reply,
            "trigger_menu": "food_menu",
            "action": "open_food_menu",
            "require_room_pin": False,
        }

    # 2. Kiểm tra yêu cầu mở menu / tiện ích & dịch vụ buồng phòng tổng quát (Room Service & Amenities)
    is_general_svc_menu_request = any(k in (items or "").lower() for k in [
        "đặt dịch vụ", "dat dich vu", "dịch vụ lên phòng", "dich vu len phong",
        "đặt thêm dịch vụ", "dat them dich vu", "thêm dịch vụ", "them dich vu",
        "dịch vụ phòng", "dich vu phong", "tiện ích phòng", "room service"
    ])
    if action in ["room_service", "housekeeping", "laundry"] and is_general_svc_menu_request:
        not_checked_in_resp = await _reject_if_room_not_checked_in()
        if not_checked_in_resp:
            return not_checked_in_resp
        if lang_code == "en-US":
            svc_reply = f"Certainly! I have opened our Room Service menu on screen for Room {current_room}. Please browse and choose your favorite items!"
        else:
            svc_reply = f"Dạ em đã mở danh mục Dịch vụ phòng trên màn hình cho Phòng {current_room} rồi ạ. Quý khách chạm chọn khăn tắm, massage spa hoặc giặt ủi nhé ạ!"
        return {
            "missing_room_number": False,
            "room_number": current_room,
            "target_room_number": current_room,
            "response": svc_reply,
            "trigger_menu": "room_service",
            "action": "open_room_service_menu",
            "require_room_pin": False,
        }

    # Kiểm tra phòng đã check-in chưa trước khi cho phép đặt dịch vụ
    room_check_order = await query_room_order_status_db(current_room, is_en=is_en)
    if not room_check_order.get("is_occupied"):
        session_manager.discard_unverified_room(session_id, current_room)
        session_manager.clear_pending_intent(session_id)
        return {
            "missing_room_number": False,
            "room_number": None,
            "target_room_number": None,
            "action": "show_map",
            "require_room_pin": False,
            "pending_service_action": None,
            "pending_service_items": None,
            "trigger_menu": None,
            "trigger_video_call": False,
            "response": room_check_order.get("message", "Phòng chưa check-in. Quý khách vui lòng qua quầy lễ tân ạ."),
            "destination_key": room_check_order.get("destination_key", "front_desk"),
        }

    # Trường hợp 4: Đã có đủ số phòng và có yêu cầu dịch vụ -> Xác nhận gửi tới đúng phòng ban kèm số phòng
    DEPT_MAP_VI = {
        "housekeeping": "phục vụ phòng và dọn dẹp",
        "room_service": "ẩm thực và đồ ăn",
        "bellman": "hành lý",
        "maintenance": "kỹ thuật và sửa chữa",
        "restaurant": "đặt bàn nhà hàng",
        "taxi": "đặt xe taxi",
        "reception": "lễ tân",
        "laundry": "giặt ủi",
        "wake_up": "báo thức",
        "cancel_service": "hủy yêu cầu dịch vụ",
    }
    DEPT_MAP_EN = {
        "housekeeping": "Room Service Department",
        "room_service": "Food & Beverage (Room Service)",
        "bellman": "Bell Services Department",
        "maintenance": "Maintenance & Engineering",
        "restaurant": "Restaurant & F&B Department",
        "taxi": "Transportation & Taxi Desk",
        "reception": "Front Desk & Reception",
        "laundry": "Room Service & Laundry Department",
        "wake_up": "Front Desk & Telephone Operator",
        "cancel_service": "Operations & Service Dispatch",
    }
    dept_name = (
        ("Lost & Found / Bell Services Department" if lang_code == "en-US" else "báo cáo đồ thất lạc và hỗ trợ tiền sảnh")
        if (action == "bellman" and is_lost_found_text(f"{items or ''} {raw_prompt}"))
        else (DEPT_MAP_EN if lang_code == "en-US" else DEPT_MAP_VI).get(action, "chuyên trách")
    )
    is_authenticated = bool(state.get("is_room_authenticated", False))
    if action == "cancel_service":
        if lang_code == "en-US":
            confirm_reply = f"Rora has received your cancellation request for Room {current_room}. The relevant department has been notified immediately! Is there anything else I can assist you with?"
        else:
            confirm_reply = f"Dạ Rora đã tiếp nhận yêu cầu hủy dịch vụ cho Phòng {current_room} rồi ạ! Em đã gửi thông báo tới các bộ phận liên quan ngay lập tức. Quý khách có cần em hỗ trợ thêm gì nữa không ạ?"
        return {
            "missing_room_number": False,
            "room_number": current_room,
            "response": confirm_reply,
            "require_room_pin": False,
            "target_room_number": current_room,
            "pending_service_action": action,
            "pending_service_items": items,
        }
    elif is_authenticated:
        # Phiên đã được xác thực mã PIN phòng trước đó -> Tiếp nhận ngay, không bắt nhập lại PIN
        if action in ["taxi", "book_taxi", "taxi_booking"]:
            if lang_code == "en-US":
                confirm_reply = f"Room {current_room}. Would you like our partner taxi hotlines to book directly, or would you like our staff to arrange a taxi for you?"
            else:
                confirm_reply = f"Dạ phòng {current_room}. Quý khách muốn tự gọi xe taxi theo số điện thoại đối tác hay nhờ nhân viên đặt xe giúp ạ?"
            return {
                "missing_room_number": False,
                "room_number": current_room,
                "response": confirm_reply,
                "require_room_pin": False,
                "target_room_number": current_room,
                "pending_service_action": "book_taxi",
                "action": "book_taxi",
                "trigger_video_call": False,
                "pending_service_items": items,
            }
        else:
            if lang_code == "en-US":
                confirm_reply = f"Rora has received your {dept_name} request for Room {current_room} and notified the team immediately! Is there anything else I can assist you with?"
            else:
                confirm_reply = f"Dạ Rora đã tiếp nhận yêu cầu {dept_name} cho Phòng {current_room} rồi ạ! Em đã gửi thông báo tới các bộ phận liên quan ngay lập tức. Quý khách có cần em hỗ trợ thêm gì nữa không ạ?"
            return {
                "missing_room_number": False,
                "room_number": current_room,
                "response": confirm_reply,
                "require_room_pin": False,
                "target_room_number": current_room,
                "pending_service_action": action,
                "pending_service_items": items,
            }
    elif action in ["taxi", "book_taxi", "taxi_booking"]:
        confirm_reply = get_room_pin_prompt(lang_code)
        return {
            "missing_room_number": False,
            "room_number": current_room,
            "response": confirm_reply,
            "require_room_pin": True,
            "target_room_number": current_room,
            "pending_service_action": "book_taxi",
            "action": "book_taxi",
            "trigger_video_call": False,
            "pending_service_items": items,
        }
    else:
        confirm_reply = get_room_pin_prompt(lang_code)

    return {
        "missing_room_number": False,
        "room_number": current_room,
        "response": confirm_reply,
        "require_room_pin": True,
        "target_room_number": current_room,
        "pending_service_action": action,
        "pending_service_items": items,
    }


async def generator_node(state: ConciergeState) -> Dict[str, Any]:
    """
    Node 2: Conversational Generator Node.
    Chạy suy luận ngôn ngữ tự nhiên tức thì với Qwen 3B, không phụ thuộc RAG hay ticket router.
    """
    prompt = state.get("prompt", "")
    lang_code = state.get("lang_code", "vi-VN")
    emotion = state.get("emotion")
    history = state.get("chat_history") or []
    current_room = state.get("room_number")
    # Pass explicit "" when skipping retrieval (chitchat) or when retrieval yielded "",
    # preventing _prepare_chat_context from re-running ChromaDB unnecessarily.
    rag_context = state.get("rag_context")
    if rag_context is None:
        rag_context = ""

    reply, detected_lang, final_code = await ollama_service.generate_response(
        prompt=prompt,
        rag_context=rag_context,
        language=lang_code,
        emotion=emotion,
        chat_history=history,
        stored_room_number=current_room,
        age_group=state.get("age_group"),
        gender=state.get("gender"),
        allow_fast_path=False,
    )

    return {
        "response": reply,
        "lang_name": detected_lang,
        "lang_code": final_code,
        "action": "conversation",
        "intent_category": "conversation",
        "destination_key": None,
        "trigger_video_call": False,
        "trigger_menu": None,
        "menu_prefill": None,
        "missing_room_number": False,
        "require_room_pin": False,
        "target_room_number": None,
        "pending_service_action": None,
        "pending_service_items": None,
        "advertisement": None,
    }


# ============================================================================
# 2. CONDITIONAL ROUTERS (Bộ điều hướng luồng)
# ============================================================================

def route_after_fast_path(state: ConciergeState) -> str:
    """Nếu trúng Fast-Path thì dừng ngay (<1ms), ngược lại chuyển sang Router."""
    if state.get("fast_path_hit"):
        return END
    return "intent_router"


def route_after_intent(state: ConciergeState) -> str:
    """Điều hướng theo kết quả phân loại ý định: Dịch vụ -> service_fsm, FAQ -> retrieval, Chitchat -> generator."""
    category = state.get("intent_category", "chitchat")
    if category == "service":
        return "service_fsm"
    elif category == "faq":
        return "retrieval"
    else:
        return "generator"


# ============================================================================
# 3. BUILD & COMPILE LANGGRAPH HARNESS
# ============================================================================

def build_concierge_graph() -> CompiledStateGraph:
    """Khởi tạo cấu trúc đồ thị trạng thái Agent Harness."""
    builder = StateGraph(cast(Any, ConciergeState))

    builder.add_node("fast_path", fast_path_node)
    builder.add_node("intent_router", intent_router_node)
    builder.add_node("retrieval", retrieval_node)
    builder.add_node("service_fsm", service_fsm_node)
    builder.add_node("generator", generator_node)

    builder.add_edge(START, "fast_path")
    builder.add_conditional_edges(
        "fast_path",
        route_after_fast_path,
        {"intent_router": "intent_router", END: END}
    )
    builder.add_conditional_edges(
        "intent_router",
        route_after_intent,
        {
            "service_fsm": "service_fsm",
            "retrieval": "retrieval",
            "generator": "generator",
        }
    )
    builder.add_edge("retrieval", "generator")
    builder.add_edge("generator", END)
    builder.add_edge("service_fsm", END)

    memory = MemorySaver()
    return builder.compile(checkpointer=memory)

# Khởi tạo Singleton Instance cho toàn backend
concierge_graph = build_concierge_graph()
