"""LangGraph Concierge state schema, Fast-Path node, and Intent Router node."""

import logging
import re
from typing import Any, Dict, List, Optional
from typing_extensions import TypedDict

from app.services.bell_request_service import is_bell_inquiry
from app.services.maintenance_request_service import is_fault_report
from app.services.ai.constants import (
    BELLMAN_MENU_TRIGGER_KEYWORDS,
    MAINTENANCE_MENU_TRIGGER_KEYWORDS,
    PILLOW_REQUEST,
    SERVICE_KEYWORDS,
    contains_keyword,
    get_room_pin_prompt,
    is_found_item_text,
    is_lost_found_text,
)
from app.services.ai.ollama_service import ollama_service
from app.services.ai.prompt_guard import screen_guest_turn
from app.services.ai.session_manager import (
    extract_room_number,
    format_invalid_room_reply,
    is_valid_hotel_room,
    session_manager,
)

logger = logging.getLogger(__name__)


class ConciergeState(TypedDict, total=False):
    """
    Trạng thái hội thoại trung tâm (Central Agent State) do LangGraph Harness quản lý.
    """
    session_id: str
    prompt: str
    catalog_match: Optional[Dict[str, Any]]
    current_query: Optional[str]
    language: Optional[str]
    lang_name: str
    lang_code: str
    emotion: Optional[str]
    age_group: Optional[str]
    gender: Optional[str]
    room_number: Optional[str]
    chat_history: List[Dict[str, str]]
    fast_path_hit: bool
    intent_category: str       # 'fast_path' | 'conversation'
    action: Optional[str]
    items: Optional[str]
    rag_context: Optional[str]
    missing_room_number: bool
    ticket_code: Optional[str]
    trigger_video_call: Optional[bool]
    destination_key: Optional[str]
    eye_expression: Optional[str]
    response: str
    require_room_pin: Optional[bool]
    target_room_number: Optional[str]
    pending_service_action: Optional[str]
    pending_service_items: Optional[str]
    status_query_type: Optional[str]
    query_type: Optional[str]
    is_room_authenticated: Optional[bool]
    trigger_menu: Optional[str]
    menu_prefill: Optional[Dict[str, Any]]
    advertisement: Optional[Dict[str, Any]]


_BARE_NO_MORE_HELP_RE = re.compile(
    r"^(?:(?:dạ|da|vâng|vang|ok|thôi|thoi|tôi|toi|mình|minh|em|anh|chị|chi)\s+)*"
    r"(?:không cần(?: gì)?(?: hỗ trợ)?(?: gì)?(?: thêm| nữa)?|"
    r"khong can(?: gi)?(?: ho tro)?(?: gi)?(?: them| nua)?|"
    r"không còn(?: gì)?(?: cần)?(?: hỗ trợ)?(?: gì)?(?: nữa)?|"
    r"khong con(?: gi)?(?: can)?(?: ho tro)?(?: gi)?(?: nua)?|"
    r"no thanks|no thank you|nothing else|no more help|no further assistance|i'?m good|all good|that'?s all)"
    r"(?:\s+(?:đâu|dau|nữa|nua|ạ|a|nhé|nhe|nha|em|rora|robot))*[\s.,!?]*$",
    re.IGNORECASE,
)

_EXPLICIT_FEEDBACK_RE = re.compile(
    r"(?:mở\s*(?:bảng\s*)?đánh\s*giá|mo\s*(?:bang\s*)?danh\s*gia|"
    r"(?:tôi|toi|mình|minh|anh|chị|chi|em)?\s*(?:muốn|muon|cần|can|xin)?\s*(?:đánh\s*giá|danh\s*gia|chấm\s*điểm|cham\s*diem|góp\s*ý|gop\s*y)|"
    r"bảng\s*đánh\s*giá|bang\s*danh\s*gia|"
    r"đánh\s*giá\s*(?:dịch\s*vụ|dich\s*vu|robot|rora|trải\s*nghiệm|khách\s*sạn)?|"
    r"danh\s*gia\s*(?:dich\s*vu|robot|rora|trai\s*nghiem|khach\s*san)?|"
    r"chấm\s*điểm\s*(?:dịch\s*vụ|robot|rora|sao)?|cham\s*diem\s*(?:dich\s*vu|robot|rora|sao)?|"
    r"khảo\s*sát\s*(?:dịch\s*vụ|hài\s*lòng)?|khao\s*sat\s*(?:dich\s*vu|hai\s*long)?|"
    r"open\s*(?:the\s*)?feedback|leave\s*(?:a\s*)?(?:feedback|review|rating)|"
    r"give\s*(?:a\s*)?(?:feedback|review|rating)|"
    r"rate\s*(?:the\s*|our\s*|your\s*)?(?:service|robot|experience|stay)?|\bfeedback\b|\bsurvey\b)",
    re.IGNORECASE,
)


def is_explicit_feedback_request(prompt: str) -> bool:
    """Return True when guest explicitly asks to open or submit a service rating/feedback panel."""
    text = (prompt or "").strip()
    if not text or not _EXPLICIT_FEEDBACK_RE.search(text):
        return False
    if is_navigation_request(text) or is_explicit_taxi_booking_request(text):
        return False
    return not _SERVICE_WORDS_RE.search(text)


def _is_map_or_nav_view_query(prompt_lower: str) -> bool:
    """Return True for map/direction viewing queries so order-review phrases ('cho tôi xem') never intercept them."""
    has_map_kw = any(k in prompt_lower for k in (
        "bản đồ", "ban do", "sơ đồ", "so do", "chỉ đường", "chi duong",
        "dẫn đường", "dan duong", "đường đi", "duong di", "đường đến", "duong den",
        "directions", "way to", "map",
    ))
    has_service_kw = any(k in prompt_lower for k in (
        "món", "mon", "đơn", "don", "đồ ăn", "do an", "order",
        "dọn", "don", "giặt", "giat", "taxi", "hành lý", "hanh ly",
    ))
    return has_map_kw and not has_service_kw


_NAV_REQUEST_RE = re.compile(
    r"chỉ đường|chi duong|dẫn đường|dan duong|đường đi|duong di|đường (?:đến|tới|toi|den)|duong (?:den|toi)|"
    r"chỉ (?:tôi|mình|em) đường|ở đâu|o dau|nằm ở|chỗ nào|tầng mấy|bản đồ|ban do|sơ đồ|so do|"
    r"dẫn (?:tôi|mình|em) (?:đến|tới|ra|lên|xuống)|đi (?:đến|tới) .+ (?:thế nào|như thế nào|sao)|"
    r"directions?|where is|where's|how (?:do i|to|can i) get|way to|take me to|guide me|map",
    re.IGNORECASE,
)
_SERVICE_WORDS_RE = re.compile(
    r"taxi|đặt xe|dat xe|giặt|giat|dọn phòng|don phong|khăn|khan tam|món|đồ ăn|do an|hành lý|hanh ly|sửa|hỏng|hong",
    re.IGNORECASE,
)
_EXPLICIT_TAXI_BOOKING_RE = re.compile(
    r"(?:đặt|dat|gọi|goi|bắt|bat|thuê|thue|cần|can|muốn|muon|book|call|need|want|arrange|order)\s+(?:giúp\s+|dùm\s+|cho\s+(?:tôi|mình|em)\s+)?(?:một\s+|1\s+|a\s+|the\s+)?(?:xe\s+)?(?:taxi|xe\s+đưa\s+đón|xe\s+ra\s+sân\s+bay|xe\s+đi|xe\s+đến|xe\s+tới|grab|cab)"
    r"|\b(?:taxi|đặt xe|dat xe|gọi xe|goi xe)\b.*\b(?:phòng|phong|room)\s*\d{3,4}\b"
    r"|\b(?:phòng|phong|room)\s*\d{3,4}\b.*\b(?:đặt|dat|gọi|goi|book|call)\s+(?:xe\s+)?(?:taxi|xe)\b",
    re.IGNORECASE,
)
_TAXI_PRICE_OR_TIME_FAQ_RE = re.compile(
    r"\b(?:bao nhiêu tiền|bao nhieu tien|giá bao nhiêu|gia bao nhieu|bảng giá|bang gia|mất bao lâu|mat bao lau|mấy phút|may phut|bao xa|how much|how far|how long|fare|price|cost)\b",
    re.IGNORECASE,
)


def is_explicit_taxi_booking_request(prompt: str) -> bool:
    """Return True when the guest is asking to book/call a taxi (even with destination words like 'đến', 'Hội An', 'bãi biển')."""
    text = (prompt or "").strip()
    if not text:
        return False
    if _TAXI_PRICE_OR_TIME_FAQ_RE.search(text):
        return False
    return bool(_EXPLICIT_TAXI_BOOKING_RE.search(text))


def is_navigation_request(prompt: str) -> bool:
    """Câu hỏi đường / vị trí rõ ràng, kể cả có số phòng ("chỉ đường đến phòng 305").
    Câu vừa hỏi đường vừa nêu dịch vụ ("đặt taxi đi tới sân bay") vẫn tính là dịch vụ."""
    text = (prompt or "").lower()
    return bool(_NAV_REQUEST_RE.search(text)) and not _SERVICE_WORDS_RE.search(text)


def pending_intent_for_turn(session_id: str, prompt: str) -> Optional[Dict[str, Any]]:
    """Yêu cầu dịch vụ đang chờ số phòng, nếu câu này là câu trả lời cho nó.
    Câu hỏi đường ("chỉ đường đến phòng 305") KHÔNG phải câu trả lời: lượt này bỏ qua yêu cầu đang chờ
    (để mở bản đồ, không bắt PIN) nhưng GIỮ NGUYÊN nó trong phiên, khách nói số phòng ở câu sau vẫn tiếp tục được."""
    pending = session_manager.get_pending_intent(session_id)
    if pending and not pending.get("waiting_for_wakeup_time") and is_navigation_request(prompt):
        logger.info(f"[Harness] Navigation request in session '{session_id}' keeps pending intent '{pending.get('action')}' untouched: '{prompt}'")
        return None
    return pending


def extract_wakeup_time(text: str) -> Optional[str]:
    """Trích xuất giờ báo thức từ câu nói của khách (vd: 6h30, 06:30, 6.00 sáng, 6h giờ sáng, 7 giờ, 6 am)."""
    if not text:
        return None
    m = re.search(
        r"\b(\d{1,2})\s*(?:h\s*(?:giờ|gio)?|:|\.|giờ|gio)\s*(\d{1,2}|rưỡi|ruoi)?\s*(?:phút|phut)?\s*(sáng|sang|trưa|trua|chiều|chieu|tối|toi|đêm|dem|am|pm|a\.m\.|p\.m\.)?\b",
        text,
        re.IGNORECASE,
    )
    if m:
        hour = int(m.group(1))
        if 0 <= hour <= 24:
            minute_raw = (m.group(2) or "").lower()
            period = (m.group(3) or "").strip()
            if minute_raw in ("rưỡi", "ruoi"):
                minute_str = "30"
            elif minute_raw.isdigit() and 0 <= int(minute_raw) <= 59:
                minute_str = f"{int(minute_raw):02d}"
            else:
                minute_str = "00"
            base = f"{hour:02d}:{minute_str}"
            return f"{base} {period}".strip() if period else base

    m_en = re.search(r"\b(\d{1,2})\s*(am|pm|a\.m\.|p\.m\.|o'clock)\b", text, re.IGNORECASE)
    if m_en:
        hour = int(m_en.group(1))
        if 0 <= hour <= 24:
            return f"{hour:02d}:00 {m_en.group(2).strip()}"
    return None


async def reject_if_room_not_checked_in(
    *,
    session_id: str,
    room_number: Optional[str],
    is_room_authenticated: bool,
    lang_code: str = "vi-VN",
    lang_name: Optional[str] = None,
    fast_path: bool = False,
) -> Optional[Dict[str, Any]]:
    """
    Hàm kiểm tra chung duy nhất cho mọi menu (Đồ ăn, Dịch vụ phòng, Kỹ thuật, Hành lý) và mọi dịch vụ phòng:
    Nếu có số phòng hợp lệ nhưng chưa xác thực PIN và phòng chưa check-in (status != OCCUPIED),
    xóa phòng chưa xác thực khỏi session và trả về chỉ dẫn ra quầy Lễ tân (front_desk).
    """
    if not room_number or not is_valid_hotel_room(room_number):
        return None
    if is_room_authenticated and session_manager.is_room_authenticated(session_id, room_number):
        return None

    from app.services.ai import concierge_graph as _cg

    is_en = lang_code == "en-US"
    room_check = await _cg.query_room_order_status_db(room_number, is_en=is_en)
    if room_check.get("is_occupied"):
        return None

    session_manager.discard_unverified_room(session_id, room_number)
    session_manager.clear_pending_intent(session_id)
    result: Dict[str, Any] = {
        "missing_room_number": False,
        "room_number": None,
        "target_room_number": None,
        "action": "show_map",
        "require_room_pin": False,
        "pending_service_action": None,
        "pending_service_items": None,
        "trigger_menu": None,
        "trigger_video_call": False,
        "response": room_check.get(
            "message",
            "This room is not checked in yet. Please visit the Front Desk."
            if is_en
            else "Phòng chưa check-in. Quý khách vui lòng qua quầy lễ tân ạ.",
        ),
        "destination_key": room_check.get("destination_key", "front_desk"),
    }
    if fast_path:
        result.update(
            {
                "fast_path_hit": True,
                "lang_name": lang_name or ("English" if is_en else "Tiếng Việt"),
                "lang_code": lang_code,
                "intent_category": "fast_path",
                "eye_expression": None,
                "advertisement": None,
            }
        )
    return result


async def fast_path_node(state: ConciergeState) -> Dict[str, Any]:
    """
    Node 1: Dynamic Fast-Path Rule Engine.
    Kiểm tra nhanh các câu hỏi thường gặp, lời chào, pass wifi, tiện ích từ RAM Cache (<1ms).
    Do Admin cấu hình động qua API Scenarios. Không gọi LLM.
    """
    prompt = state.get("prompt", "")
    language = state.get("language")
    session_id = state.get("session_id") or "default_session"

    lang_name, lang_code = ollama_service.detect_language(prompt) if not language or language == "auto" else (
        ("English", "en-US") if str(language).lower().startswith("en") else ("Tiếng Việt", "vi-VN")
    )
    blocked = screen_guest_turn(prompt, session_id, lang_name, lang_code)
    if blocked:
        return {
            "fast_path_hit": True,
            "response": blocked.response,
            "lang_name": lang_name,
            "lang_code": lang_code,
            "language": lang_name,
            "intent_category": "security_guard",
            "action": blocked.action,
            "destination_key": None,
            "trigger_video_call": False,
            "trigger_menu": None,
        }

    if state.get("catalog_match"):
        return {"fast_path_hit": False, "lang_name": lang_name, "lang_code": lang_code}

    # 0. Ưu tiên kiểm tra trực tiếp Fast-Path cho lệnh chuyển đổi ngôn ngữ giao tiếp
    early_fast_hit = ollama_service.check_fast_path_full(prompt, language)
    if early_fast_hit and early_fast_hit[3] == "switch_language":
        reply, lang_name, lang_code, action_type, action_payload = early_fast_hit
        session_manager.set_language(session_id, lang_name)
        logger.info(f"[Harness FastPath] Language switch command detected -> '{lang_name}' in <1ms")
        return {
            "fast_path_hit": True,
            "response": reply,
            "lang_name": lang_name,
            "lang_code": lang_code,
            "language": lang_name,
            "intent_category": "fast_path",
            "action": action_type,
            "destination_key": None,
            "eye_expression": (action_payload.get("eye_expression") if isinstance(action_payload, dict) else None) or "happy",
            "trigger_video_call": False,
            "trigger_menu": None,
        }

    # Chặn ngay lập tức nếu khách yêu cầu / hỏi tới số phòng không tồn tại trong hệ thống (kể cả đặt đồ ăn, dịch vụ hay trả lời pending intent)
    pending = pending_intent_for_turn(session_id, prompt)
    extracted_room_fp = extract_room_number(prompt, is_answering_room=bool(pending))
    if extracted_room_fp and not is_valid_hotel_room(extracted_room_fp):
        if not language or language.lower() in ["auto", ""]:
            lang_name, lang_code = ollama_service.detect_language(prompt)
        else:
            lang_name = language
            lang_code = "en-US" if (language.lower().startswith("en") or "english" in language.lower()) else "vi-VN"
        is_en_fp = lang_code == "en-US"
        logger.info(f"[Harness FastPath] Blocked non-existent room '{extracted_room_fp}' in session '{session_id}'")
        return {
            "fast_path_hit": True,
            "response": format_invalid_room_reply(extracted_room_fp, is_en=is_en_fp),
            "lang_name": lang_name,
            "lang_code": lang_code,
            "language": lang_name,
            "intent_category": "fast_path",
            "action": "conversation",
            "destination_key": None,
            "eye_expression": None,
            "room_number": None,
            "target_room_number": None,
            "missing_room_number": False,
            "require_room_pin": False,
            "pending_service_action": None,
            "pending_service_items": None,
            "status_query_type": None,
            "trigger_video_call": False,
            "trigger_menu": None,
        }

    # Nếu session đang chờ số phòng cho yêu cầu dịch vụ trước đó -> Bỏ qua fast-path để intent_router bóc tách số phòng
    if pending:
        logger.info(f"[Harness FastPath Bypass] Session '{session_id}' has pending intent '{pending.get('action')}', bypassing fast-path for: '{prompt}'")
        if not language or language.lower() in ["auto", ""]:
            lang_name, lang_code = ollama_service.detect_language(prompt)
        else:
            lang_name = language
            lang_code = "en-US" if (language.lower().startswith("en") or "english" in language.lower()) else "vi-VN"
        return {
            "fast_path_hit": False,
            "lang_name": lang_name,
            "lang_code": lang_code,
        }

    # Khi khách yêu cầu trực tiếp mở bảng đánh giá / chấm điểm dịch vụ -> Trả về action='show_feedback' nhất quán
    if is_explicit_feedback_request(prompt):
        if not language or language.lower() in ["auto", ""]:
            lang_name, lang_code = ollama_service.detect_language(prompt)
        else:
            lang_name = language
            lang_code = "en-US" if (language.lower().startswith("en") or "english" in language.lower()) else "vi-VN"
        feedback_reply = (
            "Certainly! Please take a quick moment to rate our service on the screen."
            if lang_code == "en-US"
            else "Dạ vâng, em đã mở bảng đánh giá trên màn hình. Quý khách chấm điểm dịch vụ giúp em nhé ạ."
        )
        return {
            "fast_path_hit": True,
            "response": feedback_reply,
            "lang_name": lang_name,
            "lang_code": lang_code,
            "language": lang_name,
            "intent_category": "fast_path",
            "action": "show_feedback",
            "destination_key": None,
            "eye_expression": "happy",
            "trigger_video_call": False,
            "trigger_menu": "feedback",
        }

    # Khi khách từ chối hỗ trợ thêm ("không cần nữa", "tôi không còn hỗ trợ gì", ...) và không có yêu cầu/hủy đơn cụ thể
    # -> Trả lời đóng phiên kèm action='show_feedback' để frontend đồng bộ mở bảng đánh giá / bước FEEDBACK.
    if _BARE_NO_MORE_HELP_RE.match(prompt.strip()):
        if not language or language.lower() in ["auto", ""]:
            lang_name, lang_code = ollama_service.detect_language(prompt)
        else:
            lang_name = language
            lang_code = "en-US" if (language.lower().startswith("en") or "english" in language.lower()) else "vi-VN"
        closing_reply = (
            "Rora is delighted to assist you! Please take a quick moment to rate our service."
            if lang_code == "en-US"
            else "Dạ vâng, Rora rất vui được hỗ trợ quý khách! Quý khách dành chút thời gian đánh giá dịch vụ giúp em nhé ạ."
        )
        return {
            "fast_path_hit": True,
            "response": closing_reply,
            "lang_name": lang_name,
            "lang_code": lang_code,
            "language": lang_name,
            "intent_category": "fast_path",
            "action": "show_feedback",
            "destination_key": None,
            "eye_expression": "happy",
            "trigger_video_call": False,
            "trigger_menu": "feedback",
        }

    prompt_lower_fp = prompt.lower()
    faq_kws_fp = [
        "ở đâu", "o dau", "mấy giờ", "may gio", "bao nhiêu", "bao nhieu", "giá", "gia", "thế nào", "the nao", "có không", "co khong",
        "where", "where's", "when", "how", "what", "giờ nào", "tầng mấy", "tang may", "bao xa", "bảng giá", "quy định", "chính sách",
        "gồm những gì", "gom nhung gi", "có những gì", "co nhung gi",
        "đi tới", "di toi", "đi đến", "di den", "tới", "đến", "den", "chỉ đường", "chi duong",
        "dẫn đường", "dan duong", "hướng dẫn đường", "lối đi", "loi di", "lối lên", "loi len", "lối xuống", "loi xuong",
        "đường đến", "duong den", "đường đi", "duong di", "đường ra", "duong ra", "vị trí", "vi tri", "chỉ tôi", "chi toi",
        "dẫn tôi", "dan toi", "cách đi", "cach di", "làm sao để đến", "lam sao de den",
        "nhà vệ sinh", "nha ve sinh", "toilet", "wc", "restroom", "washroom",
        "bản đồ", "ban do", "sơ đồ", "so do", "directions", "way to", "show me the way", "take me to",
    ]
    is_asking_info_fp = contains_keyword(prompt_lower_fp, faq_kws_fp)
    stored_room_fp = extracted_room_fp or state.get("room_number") or session_manager.get_authenticated_room(session_id)

    # Lệnh mở trực tiếp Menu Dịch vụ phòng (khăn tắm, gối chăn, dọn phòng, spa, giặt ủi)
    if not is_asking_info_fp and re.search(
        r"\b(?:mở|mo|xem|hiện|hien|cho xem|đặt|dat|gọi|goi|muốn|muon|cần|can|open|show|order)\b.*\b(?:menu\s*dịch vụ|dịch vụ phòng|dich vu phong|tiện ích phòng|tien ich phong|room service)\b"
        r"|^(?:menu\s*dịch vụ(?:\s*phòng)?|dịch vụ phòng|dich vu phong|room service|open room service(?:\s*menu)?)$",
        prompt_lower_fp,
    ):
        lang_name_rs, lang_code_rs = (
            ollama_service.detect_language(prompt)
            if not language or language.lower() in ["auto", ""]
            else (language, "en-US" if (language.lower().startswith("en") or "english" in language.lower()) else "vi-VN")
        )
        not_checked_in_rs = await reject_if_room_not_checked_in(
            session_id=session_id,
            room_number=stored_room_fp,
            is_room_authenticated=bool(state.get("is_room_authenticated")),
            lang_code=lang_code_rs,
            lang_name=lang_name_rs,
            fast_path=True,
        )
        if not_checked_in_rs:
            return not_checked_in_rs
        reply_rs = (
            "Here is our in-room service menu. You can tap items or speak directly to order towels, housekeeping, laundry, or spa!"
            if lang_code_rs == "en-US"
            else "Dạ đây là menu dịch vụ phòng. Quý khách có thể chọn trực tiếp hoặc nói với em món dịch vụ cần phục vụ nhé ạ!"
        )
        return {
            "fast_path_hit": True,
            "response": reply_rs,
            "lang_name": lang_name_rs,
            "lang_code": lang_code_rs,
            "intent_category": "fast_path",
            "action": "open_room_service_menu",
            "destination_key": None,
            "trigger_video_call": False,
            "trigger_menu": "room_service",
            "missing_room_number": False,
            "room_number": stored_room_fp,
            "target_room_number": stored_room_fp,
        }

    # Khách nhặt được đồ của người khác và muốn trả / báo cho khách sạn -> Cảm ơn & chỉ đường tới Quầy Lễ Tân
    if is_found_item_text(prompt):
        lang_name_fi, lang_code_fi = (
            ollama_service.detect_language(prompt)
            if not language or language.lower() in ["auto", ""]
            else (language, "en-US" if (language.lower().startswith("en") or "english" in language.lower()) else "vi-VN")
        )
        is_en_fi = lang_code_fi == "en-US"
        reply_fi = (
            "Thank you so much for your kindness! Please bring the found item to the Front Desk in the main lobby "
            "(shown on the map on screen) so our team can safely log it and return it to its owner!"
            if is_en_fi
            else "Dạ Rora cảm ơn tấm lòng của quý khách! Quý khách vui lòng mang món đồ nhặt được tới Quầy Lễ Tân ngay tại sảnh chính "
            "(như vị trí trên bản đồ) để nhân viên ghi nhận và sớm trao trả cho chủ nhân ạ!"
        )
        try:
            from app.services.ai.scenario_service import scenario_service
            scn_fi = scenario_service.match_fast_path(prompt, lang_code=lang_code_fi, scenario_ids=frozenset({"scn-found-item-return"}))
            if scn_fi and scn_fi[0]:
                reply_fi = scn_fi[0]
        except Exception:
            pass
        return {
            "fast_path_hit": True,
            "response": reply_fi,
            "lang_name": lang_name_fi,
            "lang_code": lang_code_fi,
            "language": lang_name_fi,
            "intent_category": "fast_path",
            "action": "show_map",
            "destination_key": "front_desk",
            "eye_expression": "happy",
            "trigger_video_call": False,
            "trigger_menu": None,
            "missing_room_number": False,
            "require_room_pin": False,
        }

    # Nếu khách yêu cầu dịch vụ phòng thực tế (Actionable Service Request) -> Bỏ qua fast-path để intent_router & service_fsm xử lý
    is_service_action = any(
        any(re.search(rf'\b{re.escape(k)}\b', prompt_lower_fp) for k in kws)
        for act, kws in SERVICE_KEYWORDS.items()
        if act not in ["chitchat", "faq"]
    ) or PILLOW_REQUEST.search(prompt_lower_fp) or is_lost_found_text(prompt) or is_fault_report(prompt)
    pending_fp = pending_intent_for_turn(session_id, prompt)

    is_actionable_call = bool(re.search(
        r'\b(cho (tôi|toi|mình|em|phòng|phong)|xin|lấy|mang|đem|gửi|thêm|mượn|cần|muốn|muon|đặt|yêu cầu|'
        r'vui lòng|vui long|order|bring|send|give me|need|would like|want)\b',
        prompt_lower_fp,
        re.IGNORECASE
    )) or is_lost_found_text(prompt) or is_fault_report(prompt) or any(k in prompt_lower_fp for k in [
        'đặt dịch vụ', 'dat dich vu', 'dịch vụ lên phòng', 'dich vu len phong', 'thêm dịch vụ', 'them dich vu',
        'dịch vụ phòng', 'dich vu phong', 'hỗ trợ hành lý', 'ho tro hanh ly', 'mang hành lý', 'gửi hành lý',
        'menu hành lý', 'menu hanh ly', 'menu bellman', 'danh mục hành lý', 'dịch vụ hành lý',
        'xách đồ', 'chuyển phòng', 'báo mất', 'bao mat', 'đồ thất lạc', 'do that lac', 'thất lạc', 'that lac',
        'giặt ủi', 'giat ui', 'giặt là', 'giat la', 'giặt sấy', 'giat say', 'ủi đồ', 'laundry',
        'luggage assistance'
    ])

    query_status_kws_fp = SERVICE_KEYWORDS.get("query_order_status", [])
    is_reject_inquiry_fp = any(k in prompt_lower_fp for k in [
        "từ chối", "tu choi", "bị từ chối", "bi tu choi",
        "bị hủy", "bi huy",
        "không nhận", "khong nhan",
        "rejected", "declined", "cancelled",
        "lý do", "ly do", "tại sao", "tai sao", "vì sao", "vi sao", "sao lại"
    ]) and any(k in prompt_lower_fp for k in ["từ chối", "tu choi", "hủy", "huy", "không nhận", "khong nhan", "bỏ", "rejected", "declined", "cancelled"])
    is_query_status_fp = (not _is_map_or_nav_view_query(prompt_lower_fp)) and (
        any(k in prompt_lower_fp for k in query_status_kws_fp) or is_reject_inquiry_fp
    )
    # Bỏ qua Fast-Path nếu có pending intent, hoặc tra cứu tiến độ đơn món/dịch vụ, hoặc yêu cầu hành động dịch vụ
    is_taxi_booking_fp = is_explicit_taxi_booking_request(prompt)
    if pending_fp or is_query_status_fp or is_reject_inquiry_fp or is_taxi_booking_fp or (is_service_action and not is_asking_info_fp and (is_actionable_call or not stored_room_fp)):
        if not language or language.lower() in ["auto", ""]:
            lang_name, lang_code = ollama_service.detect_language(prompt)
        else:
            lang_name = language
            lang_code = "en-US" if (language.lower().startswith("en") or "english" in language.lower()) else "vi-VN"
        return {
            "fast_path_hit": False,
            "lang_name": lang_name,
            "lang_code": lang_code,
        }

    has_explicit_kb_ctx = bool((state.get("rag_context") or "").strip())
    fast_hit = None if has_explicit_kb_ctx else ollama_service.check_fast_path_full(prompt, language)
    if fast_hit:
        fast_action_check = fast_hit[3] if len(fast_hit) > 3 else None
        if fast_action_check in ("open_food_menu", "open_room_service_menu") and _is_map_or_nav_view_query(prompt_lower_fp):
            fast_hit = None
    if fast_hit:
        reply = fast_hit[0]
        lang_name = fast_hit[1]
        lang_code = fast_hit[2]
        action_type = fast_hit[3] if len(fast_hit) > 3 else None
        action_payload = fast_hit[4] if len(fast_hit) > 4 else None

        dest_key = action_payload.get("destination_key") if isinstance(action_payload, dict) else None
        is_restaurant_dir_query = (
            any(k in prompt_lower_fp for k in ["nhà hàng", "nha hang", "restaurant"])
            and any(k in prompt_lower_fp for k in ["ở đâu", "o dau", "chỉ đường", "chi duong", "dẫn đường", "dan duong", "đường đến", "duong den", "đường đi", "duong di", "tầng mấy", "tang may", "where is", "where's", "directions", "way to"])
            and not any(k in prompt_lower_fp for k in ["ăn sáng", "an sang", "buffet", "breakfast"])
        )
        if action_type == "none" and is_restaurant_dir_query and not dest_key:
            action_type = "show_map"
            dest_key = "restaurant"

        is_direction_fast_hit = action_type == "show_map" or bool(dest_key)
        if is_direction_fast_hit and reply:
            # Never ask permission to open the map when showing directions; map + QR open automatically.
            reply = re.sub(
                r'\s*(?:Quý khách có muốn (?:Rora |em )?mở bản đồ[^?.!]*\?|Would you like me to show directions on the map[^?.!]*\?)',
                '',
                reply,
                flags=re.IGNORECASE,
            ).strip()

        if action_payload and action_payload.get("invalid_room"):
            return {
                "fast_path_hit": True,
                "response": reply,
                "lang_name": lang_name,
                "lang_code": lang_code,
                "language": lang_name,
                "intent_category": "fast_path",
                "action": action_type or "conversation",
                "destination_key": None,
                "room_number": None,
                "target_room_number": None,
                "missing_room_number": False,
                "require_room_pin": False,
                "pending_service_action": None,
                "pending_service_items": None,
                "status_query_type": None,
                "trigger_video_call": False,
                "trigger_menu": None,
            }
        eye_expr = action_payload.get("eye_expression") if isinstance(action_payload, dict) else None
        matched_ad = action_payload.get("advertisement") if isinstance(action_payload, dict) else None
        is_vc = action_type in ["trigger_video_call", "call_reception"]
        trigger_menu = None
        if action_type == "open_food_menu":
            trigger_menu = "food_menu"
        elif action_type == "open_room_service_menu":
            trigger_menu = "room_service"
        elif action_type == "open_maintenance_menu":
            trigger_menu = "maintenance"
        elif action_type == "open_bellman_menu":
            trigger_menu = "bellman"
        elif isinstance(action_payload, dict) and action_payload.get("trigger_menu"):
            trigger_menu = action_payload.get("trigger_menu")
        elif action_type == "switch_language":
            session_manager.set_language(session_id, lang_name)
        logger.info(f"[Harness FastPath] Matched dynamic scenario! Fast response in <1ms for: '{prompt[:30]}...' (eye: {eye_expr}, action: {action_type})")
        explicit_fast_room = action_payload.get("target_room_number") if isinstance(action_payload, dict) else None
        verified_fast_room = state.get("room_number") if state.get("is_room_authenticated") else None
        fast_room = explicit_fast_room or (extracted_room_fp if trigger_menu else None) or verified_fast_room
        if trigger_menu in ("food_menu", "room_service", "maintenance", "bellman"):
            not_checked_in_menu = await reject_if_room_not_checked_in(
                session_id=session_id,
                room_number=fast_room,
                is_room_authenticated=bool(state.get("is_room_authenticated")),
                lang_code=lang_code,
                lang_name=lang_name,
                fast_path=True,
            )
            if not_checked_in_menu:
                return not_checked_in_menu
            dest_key = None
        return {
            "fast_path_hit": True,
            "response": reply,
            "lang_name": lang_name,
            "lang_code": lang_code,
            "intent_category": "fast_path",
            "action": action_type or "fast_path",
            "destination_key": dest_key,
            "eye_expression": eye_expr,
            "trigger_video_call": is_vc,
            "trigger_menu": trigger_menu,
            "advertisement": matched_ad,
            "missing_room_number": False,
            "room_number": fast_room,
            "target_room_number": fast_room,
        }

    # Fast-path cho yêu cầu mở bản đồ chung chung ("cho tôi xem bản đồ", "mở bản đồ", "map của tôi đâu") tránh timeout 4.8s LLM
    if _is_map_or_nav_view_query(prompt_lower_fp) and any(k in prompt_lower_fp for k in ["bản đồ", "ban do", "sơ đồ", "so do", "map"]):
        from app.services.ai.ai_poi_detector import _detect_destination_poi
        quick_dest = _detect_destination_poi(prompt, "", stored_room_fp, session_id=session_id)
        if quick_dest:
            is_en_fp = bool(language and ("en" in language.lower())) or bool(re.search(r'\b(show|open|map|where|directions)\b', prompt_lower_fp))
            return {
                "fast_path_hit": True,
                "response": (
                    "Here is the hotel wayfinding map on the screen. You can scan the QR code on the screen to save directions on your mobile phone."
                    if is_en_fp
                    else "Dạ bản đồ chỉ đường đã được mở ngay trên màn hình ạ. Quý khách có thể quét mã QR trên màn hình để lưu lại chỉ dẫn đường đi trên điện thoại nhé ạ."
                ),
                "lang_name": "English" if is_en_fp else "Vietnamese",
                "lang_code": "en-US" if is_en_fp else "vi-VN",
                "intent_category": "fast_path",
                "action": "show_map",
                "destination_key": quick_dest,
                "eye_expression": None,
                "trigger_video_call": False,
                "trigger_menu": None,
                "missing_room_number": False,
                "require_room_pin": False,
                "pending_service_action": None,
                "pending_service_items": None,
                "room_number": stored_room_fp,
                "target_room_number": stored_room_fp,
            }

    # Tự động nhận diện ngôn ngữ nếu chưa có
    if not language or language.lower() in ["auto", ""]:
        lang_name, lang_code = ollama_service.detect_language(prompt)
    else:
        lang_name = language
        lang_code = "en-US" if (language.lower().startswith("en") or "english" in language.lower()) else "vi-VN"

    return {
        "fast_path_hit": False,
        "eye_expression": None,
        "lang_name": lang_name,
        "lang_code": lang_code,
    }


async def intent_router_node(state: ConciergeState) -> Dict[str, Any]:
    """
    Node 2: Fast Intent Router & Slot Extractor (0ms).
    Phân loại ý định khách hàng tức thì, bóc tách số phòng và quản lý pending intent dịch vụ.
    """
    import re
    session_id = state.get("session_id") or "default_session"
    prompt = state.get("prompt", "")
    # Làm sạch wake-up word Rora ở đầu câu (nếu khách nói kèm mệnh lệnh)
    clean_prompt = re.sub(r'^(?:hey rora|chào rora|chao rora|rora ơi|rora oi|hello rora|hi rora|rora)[\,\.\!\s]*', '', prompt, flags=re.IGNORECASE).strip() or prompt
    prompt_lower = clean_prompt.lower().strip()

    # Kiểm tra xem session có pending_intent đang chờ số phòng không (câu hỏi đường thì bỏ qua, không xoá)
    pending = pending_intent_for_turn(session_id, clean_prompt)
    is_answering = bool(pending)

    # 1. Bóc tách nhanh số phòng linh hoạt
    extracted_room = extract_room_number(clean_prompt, is_answering_room=is_answering)
    if extracted_room and not is_valid_hotel_room(extracted_room):
        logger.info(f"[Harness FastRouter] Blocked non-existent room '{extracted_room}' in session '{session_id}'")
        return {
            "intent_category": "service",
            "action": "invalid_room",
            "items": clean_prompt,
            "room_number": extracted_room,
            "session_id": session_id,
        }

    # Chỉ tái sử dụng số phòng đã được xác thực PIN hoặc số phòng được nêu trong chính lượt nói này
    pending_wakeup_room = pending.get("room_number") if (pending and pending.get("waiting_for_wakeup_time")) else None
    current_room = state.get("room_number") or session_manager.get_authenticated_room(session_id) or pending_wakeup_room
    if extracted_room:
        current_room = extracted_room

    # 2. Heuristic nhận diện dịch vụ khách sạn (< 0.1ms) từ centralized constants

    # Ưu tiên số 1: Kiểm tra intent tra cứu tiến độ / trạng thái / lý do từ chối đơn món & dịch vụ
    query_status_kws = SERVICE_KEYWORDS.get("query_order_status", [])
    is_reject_inquiry = any(k in prompt_lower for k in [
        "từ chối", "tu choi", "bị từ chối", "bi tu choi",
        "bị hủy", "bi huy",
        "không nhận", "khong nhan",
        "rejected", "declined", "cancelled"
    ]) or (any(k in prompt_lower for k in [
        "tại sao", "tai sao", "sao lại", "sao lai", "vì sao", "vi sao", "lý do", "ly do", "sao không", "sao"
    ]) and any(k in prompt_lower for k in ["từ chối", "tu choi", "hủy", "huy", "không nhận", "khong nhan", "bỏ", "rejected", "declined", "cancelled"]))
    is_map_or_nav_view_req = _is_map_or_nav_view_query(prompt_lower)
    is_review_order = (not is_map_or_nav_view_req) and any(k in prompt_lower for k in [
        "xem lại", "xem lai", "cho tôi xem", "cho toi xem", "cho xem",
        "xem món", "xem mon", "xem đơn", "xem don", "xem đồ", "xem do",
        "món đồ đặc", "mon do dac", "món đồ đạc", "mon do dac",
        "món đã đặt", "mon da dat", "đơn đã đặt", "don da dat", "đồ đã đặt", "do da dat",
        "tôi đã đặt", "toi da dat", "tôi đã gọi", "toi da goi",
        "đã đặt những gì", "da dat nhung gi", "đã gọi những gì", "da goi nhung gi",
        "review order", "show order", "view order", "what did i order", "see what i ordered"
    ])
    is_explicit_order_intent = (not is_reject_inquiry) and (not is_review_order) and any(k in prompt_lower for k in [
        "đặt món", "dat mon", "gọi món", "goi mon", "order món", "order mon",
        "cho tôi gọi", "cho tôi đặt", "muốn gọi", "muốn đặt", "gọi đồ ăn", "đặt đồ ăn",
        "đặt dịch vụ", "dat dich vu", "đặt thêm dịch vụ", "dat them dich vu",
        "dịch vụ lên phòng", "dich vu len phong", "dịch vụ phòng", "dich vu phong",
        "muốn đặt dịch vụ", "muon dat dich vu", "muốn đặt thêm", "muon dat them",
        "thêm dịch vụ", "them dich vu", "yêu cầu dịch vụ"
    ])
    has_status_timing_kw = any(k in prompt_lower for k in [
        "xong chưa", "xong chua", "tới đâu", "toi dau", "đến đâu", "den dau",
        "tiến độ", "tien do", "trạng thái", "trang thai", "khi nào có", "bao giờ có",
        "chờ lâu", "đợi lâu", "nấu xong", "lam xong", "dọn xong", "don xong",
        "dọn tới", "don toi", "dọn đến", "don den",
        "tới phòng chưa", "toi phong chua", "đến phòng chưa", "den phong chua",
        "lên phòng chưa", "len phong chua", "đã lên phòng chưa", "da len phong chua",
        "tới chưa", "toi chua", "đến chưa", "den chua", "mang tới chưa", "mang toi chua",
        "giao tới chưa", "giao toi chua", "có chưa", "co chua", "đã có chưa", "da co chua",
        "đã tới", "da toi", "đã đến", "da den"
    ])
    is_chitchat_mood = bool(re.search(r'\b(tâm trạng|tam trang|cảm xúc|cam xuc|cảm thấy|cam thay|khỏe không|khoe khong|bạn tên là|em tên là|em mấy tuổi)\b', prompt_lower))
    is_query_status = (not is_map_or_nav_view_req) and (not is_chitchat_mood) and (is_reject_inquiry or is_review_order or any(k in prompt_lower for k in query_status_kws)) and (not is_explicit_order_intent or has_status_timing_kw or is_reject_inquiry or is_review_order)
    if is_query_status:
        # Tra cứu trạng thái đơn món & dịch vụ: TUYỆT ĐỐI không dùng số phòng cũ của khách trước
        action = "query_order_status"
        category = "service"
        prompt_inq_check = clean_prompt.lower()
        is_svc_inq_flag = bool(re.search(
            r'\b(dọn|don|dọn dẹp|vệ sinh|ve sinh|khăn|khan|khăn tắm|gối|goi|chăn|chan|buồng|buong|housekeeping|room service|dịch vụ|dich vu|giặt|giat|giặt ủi|massage|mát xa|mat xa|spa|nệm|nem|tiện ích|tien ich)\b',
            prompt_inq_check,
            re.IGNORECASE
        ))
        is_food_inq_flag = bool(re.search(
            r'\b(món|mon|món ăn|mon an|bếp|bep|nấu|nau|chế biến|đồ ăn|do an|cơm|com|phở|pho|pizza|thực đơn|thuc don|thức ăn|thuc an|đồ uống|do uong)\b',
            prompt_inq_check,
            re.IGNORECASE
        )) or bool(re.search(r'\b(ăn|uống|nước|thức uống)\b', prompt_inq_check, re.IGNORECASE))
        if is_bell_inquiry(prompt_inq_check):
            # "Hành lý tôi đem lên chưa" asks about a Bellman request, not the latest food order.
            detected_q_type = "bellman"
        elif is_svc_inq_flag and not is_food_inq_flag:
            detected_q_type = "service"
        elif is_food_inq_flag and not is_svc_inq_flag:
            detected_q_type = "food"
        else:
            detected_q_type = "general"

        if extracted_room:
            current_room = extracted_room
            session_manager.set_room_number(session_id, extracted_room)
            session_manager.clear_pending_intent(session_id)
        elif is_answering and pending and pending.get("action") == "query_order_status":
            current_room = extracted_room or current_room
            if current_room:
                session_manager.set_room_number(session_id, current_room)
            detected_q_type = pending.get("query_type") or detected_q_type
            session_manager.clear_pending_intent(session_id)
        elif current_room:
            # Đã có số phòng trong session (từ đặt món, chọn phòng hoặc chat trước đó) -> Tái sử dụng
            session_manager.clear_pending_intent(session_id)
        else:
            current_room = None
            session_manager.set_pending_intent(session_id, {
                "action": "query_order_status",
                "items": clean_prompt,
                "prompt": clean_prompt,
                "query_type": detected_q_type,
            })
        return {
            "intent_category": category,
            "action": action,
            "items": clean_prompt,
            "query_type": detected_q_type,
            "is_reject_inquiry": is_reject_inquiry,
            "room_number": current_room,
            "session_id": session_id,
        }

    # 3. Phân loại Category & FAQ / Facility / Nearby Exploration Keywords (KHÔNG BAO GIỜ HỎI SỐ PHÒNG NẾU LÀ CÂU HỎI THÔNG TIN)
    faq_keywords = [
        "ở đâu", "o dau", "mấy giờ", "may gio", "bao nhiêu", "bao nhieu", "giá", "gia", "thế nào", "the nao", "có không", "co khong",
        "where", "where's", "when", "how", "what", "giờ nào", "tầng mấy", "tang may", "bao xa",
        "chỉ đường", "chi duong", "đường nào", "hướng nào", "đi vệ sinh", "nhà vệ sinh", "nha ve sinh",
        "đi tới", "di toi", "đi đến", "di den", "tới", "đến", "dẫn đường", "dan duong",
        "lối đi", "loi di", "lối lên", "loi len", "lối xuống", "đường đến", "duong den",
        "đường đi", "duong di", "đường ra", "vị trí", "vi tri", "chỉ tôi", "dẫn tôi", "cách đi", "làm sao để đến",
        "toilet", "wc", "restroom", "washroom", "phòng vệ sinh", "bản đồ", "ban do", "sơ đồ", "so do", "directions", "way to", "show me the way", "take me to",
        "có món gì", "có những gì", "gồm những gì", "những món nào", "xem thực đơn", "xem menu",
        "thực đơn", "menu", "có dịch vụ gì", "chi phí thế nào", "bảng giá", "quy định", "chính sách",
        # Từ khóa khám phá xung quanh, ngoại khu, chợ đêm, danh thắng
        "gần đây", "xung quanh", "quanh đây", "gần khách sạn", "ngoại khu", "chợ đêm", "chợ",
        "bãi biển", "biển", "tắm biển", "cầu rồng", "hội an", "bà nà", "ngũ hành sơn", "sơn trà",
        "có gì", "có gì chơi", "chơi gì", "ăn gì", "đi đâu", "tham quan", "du lịch", "địa điểm",
        "vui chơi", "chỗ chơi", "chỗ vui", "khu vui chơi", "nơi chơi", "đi chơi", "giải trí", "gợi ý",
        "chỗ nào", "quán ăn", "quán hải sản", "ăn hải sản", "mua sắm", "check in", "checkin", "ngắm cảnh",
        "nearby", "around here", "night market", "attractions", "sightseeing", "places to visit", "beach",
        "fun place", "fun places", "place to play", "places to play", "for me to play", "where to play", "to play",
        "things to do", "what to do", "entertainment", "activities", "hang out", "go out", "karaoke", "rooftop",
        "sky lounge", "pool", "spa", "gym", "recommend", "suggestions", "famous place", "landmarks"
    ]
    _chitchat_co_khong_re = re.compile(
        r"\b(bị ngu|ngu|ngáo|khùng|điên|dốt|ngốc|khỏe|mệt|buồn|vui|chán|rảnh|ngủ|biết hát|biết nhảy|có người yêu|ế)\b"
    )
    has_co_khong = bool(re.search(r"\bcó\b.+\bkhông\b", prompt_lower)) and not _chitchat_co_khong_re.search(prompt_lower)
    is_asking_info = contains_keyword(prompt_lower, faq_keywords) or has_co_khong

    catalog_match = state.get("catalog_match")
    action = None
    if catalog_match:
        action = catalog_match["action"]
    elif is_explicit_taxi_booking_request(clean_prompt):
        action = "taxi"
    elif not is_asking_info:
        SERVICE_INTENT_PRIORITY = [
            "cancel_service",
            "taxi",
            "restaurant",
            "concierge",
            "wake_up",
            "laundry",
            "maintenance",
            "bellman",
            "housekeeping",
            "room_service",
        ]
        for act in SERVICE_INTENT_PRIORITY:
            kws = SERVICE_KEYWORDS.get(act, [])
            if contains_keyword(prompt_lower, kws) or (act == "housekeeping" and PILLOW_REQUEST.search(prompt_lower)):
                action = act
                break
        # Device + symptom ("tivi không lên hình", "điều hòa chảy nước", "my room has lost the wifi") is a repair
        # even when food/amenity words such as "nước" also match.
        if action in (None, "room_service", "housekeeping") and is_fault_report(clean_prompt):
            action = "maintenance"
        elif action is None and is_lost_found_text(clean_prompt):
            action = "bellman"
    # "menu hành lý" / "menu đồ ăn" / "menu kỹ thuật" contain the FAQ word "menu" but explicitly ask to open a service menu.
    if not action and any(k in prompt_lower for k in BELLMAN_MENU_TRIGGER_KEYWORDS):
        action = "bellman"
    elif not action and any(k in prompt_lower for k in MAINTENANCE_MENU_TRIGGER_KEYWORDS):
        action = "maintenance"
    elif not action and any(k in prompt_lower for k in (
        "menu đồ ăn", "menu do an", "menu món", "menu mon", "menu ẩm thực", "thực đơn món", "food menu", "dining menu",
    )):
        action = "room_service"

    items_text = clean_prompt
    if pending and pending.get("waiting_for_wakeup_time") and not action:
        wk_time = extract_wakeup_time(clean_prompt)
        if wk_time:
            action = "wake_up"
            items_text = f"Báo thức lúc {wk_time}"
            if current_room:
                session_manager.clear_pending_intent(session_id)
            else:
                session_manager.set_pending_intent(session_id, {
                    "action": "wake_up",
                    "items": items_text,
                    "prompt": clean_prompt,
                })
            return {
                "intent_category": "service",
                "action": "wake_up",
                "items": items_text,
                "room_number": current_room,
                "session_id": session_id,
            }

    if action:
        category = "service"
        if action == "wake_up":
            wk_time = extract_wakeup_time(clean_prompt)
            if wk_time:
                items_text = f"Báo thức lúc {wk_time}"
            else:
                items_text = ""
                session_manager.set_pending_intent(session_id, {
                    "action": "wake_up",
                    "items": "",
                    "prompt": clean_prompt,
                    "room_number": current_room,
                    "waiting_for_wakeup_time": True,
                })
                return {
                    "intent_category": category,
                    "action": action,
                    "items": "",
                    "room_number": current_room,
                    "session_id": session_id,
                }
        # Nếu đã có số phòng thì xóa pending_intent cũ nếu có
        if current_room:
            session_manager.clear_pending_intent(session_id)
        else:
            # Chưa có số phòng -> Lưu pending_intent để chờ câu sau khách trả lời số phòng
            session_manager.set_pending_intent(session_id, {
                "action": action,
                "items": items_text,
                "catalog_match": catalog_match,
                "prompt": clean_prompt,
            })
    elif extracted_room and pending:
        # Khách vừa bổ sung số phòng cho yêu cầu đang chờ!
        action = pending.get("action")
        items_text = pending.get("items") or pending.get("prompt") or clean_prompt
        query_type_val = pending.get("query_type")
        category = "service"
        session_manager.clear_pending_intent(session_id)
        logger.info(f"[Harness FastRouter] Resolved pending intent '{action}' (type={query_type_val}) with room '{extracted_room}': {items_text}")
        return {
            "intent_category": category,
            "action": action,
            "items": items_text,
            "catalog_match": pending.get("catalog_match"),
            "query_type": query_type_val,
            "room_number": current_room,
            "session_id": session_id,
        }
    elif is_asking_info:
        category = "faq"
        action = "faq"
    elif extracted_room and not action:
        # Khách chỉ nói số phòng, chưa có yêu cầu dịch vụ cụ thể
        action = "provide_room_number"
        category = "service"
    else:
        category = "chitchat"
        action = "chitchat"

    logger.info(f"[Harness FastRouter] session='{session_id}', category='{category}', action='{action}', room='{current_room}'")
    return {
        "intent_category": category,
        "action": action,
        "items": items_text,
        "catalog_match": catalog_match,
        "room_number": current_room,
        "session_id": session_id,
    }


_FOLLOWUP_SKIP_ACTIONS = {
    "taxi",
    "book_taxi",
    "taxi_booking",
    "concierge",
    "provide_room_number",
    "invalid_room",
    "open_food_menu",
    "open_room_service_menu",
    "open_maintenance_menu",
    "open_bellman_menu",
    "show_facilities",
    "show_feedback",
}
_FOLLOWUP_SKIP_TEXT_RE = re.compile(
    r"(không có phòng|does not have room|không tồn tại|chưa làm thủ tục nhận phòng|chưa check-in|"
    r"xin số phòng|nhập mã pin|4-digit room pin|enter your pin|"
    r"đặt báo thức lúc mấy giờ|schedule your wake-up call|"
    r"đánh giá dịch vụ|rate our service|tạm biệt|goodbye|hẹn gặp lại)",
    re.IGNORECASE,
)
_FOLLOWUP_ALREADY_RE = re.compile(
    r"(hỗ trợ\s+(?:gì\s+thêm|thêm\s+gì)|"
    r"(?:muốn|cần)\s+(?:em\s+|rora\s+)?hỗ\s+trợ|"
    r"cần\s+(?:rora|em)\s+hỗ\s+trợ|"
    r"giúp\s+gì\s+(?:cho\s+)?quý\s+khách|"
    r"giúp\s+gì\s+thêm|"
    r"further\s+assistance|"
    r"assist\s+you\s+(?:further|today)|"
    r"help\s+you\s+(?:further|today)|"
    r"anything\s+else\s+(?:i|we)\s+can\s+(?:help|assist)|"
    r"how\s+may\s+i\s+(?:help|assist)|"
    r"how\s+can\s+i\s+help)",
    re.IGNORECASE,
)


def has_followup_question(text: Optional[str]) -> bool:
    """Return True when reply already asks if the guest needs/wants further assistance."""
    return bool(text and _FOLLOWUP_ALREADY_RE.search(text))


def ensure_followup_question(
    reply: Optional[str],
    *,
    action: Optional[str] = None,
    lang_code: str = "vi-VN",
    missing_room: bool = False,
    require_pin: bool = False,
    trigger_menu: Optional[str] = None,
    trigger_video_call: bool = False,
) -> str:
    """Append a polite further-assistance question after every completed request."""
    if require_pin and not missing_room:
        return get_room_pin_prompt(lang_code)
    base = (reply or "").strip()
    if not base:
        return base
    if missing_room or require_pin or trigger_menu or trigger_video_call:
        return base
    if (action or "") in _FOLLOWUP_SKIP_ACTIONS:
        return base
    if base.rstrip().endswith("?") or _FOLLOWUP_SKIP_TEXT_RE.search(base) or has_followup_question(base):
        return base

    is_en = bool(lang_code and str(lang_code).lower().startswith("en"))
    suffix = "Would you like any further assistance?" if is_en else "Quý khách có muốn em hỗ trợ gì thêm không ạ?"
    separator = " " if base.endswith((".", "!", "?", "…")) else ". "
    return f"{base}{separator}{suffix}"
