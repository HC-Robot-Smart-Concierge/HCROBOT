import logging
import os
import re
import time
from typing import Dict, Any, List, Optional

logger = logging.getLogger(__name__)


def is_ai_dialog_logging_enabled() -> bool:
    """Kiểm tra biến môi trường LOG_AI_DIALOG để bật/tắt log hội thoại AI."""
    return os.getenv("LOG_AI_DIALOG", "").strip().lower() in {"1", "true", "yes", "on"}


def log_ai_dialog_turn(
    session_id: str,
    role: str,
    content: str,
    room_number: Optional[str] = None,
    language: str = "vi-VN",
    intent_action: Optional[str] = None,
    max_chars: int = 80,
) -> None:
    """Ghi log một dòng tóm tắt lượt hội thoại AI ra terminal khi bật LOG_AI_DIALOG."""
    if not is_ai_dialog_logging_enabled():
        return
    clean_text = " ".join((content or "").split())
    if len(clean_text) > max_chars:
        clean_text = f"{clean_text[:max_chars]}..."
    logger.info(
        "[AIDialog] session=%s room=%s role=%s action=%s lang=%s text=%r",
        session_id,
        room_number or "-",
        role,
        intent_action or "-",
        language,
        clean_text,
    )

WORD_TO_DIGIT = {
    'không': '0', 'khong': '0', 'linh': '0', 'lẻ': '0', 'le': '0',
    'một': '1', 'mot': '1', 'mốt': '1', '1': '1',
    'hai': '2', '2': '2',
    'ba': '3', '3': '3',
    'bốn': '4', 'bon': '4', 'tư': '4', 'tu': '4', '4': '4',
    'năm': '5', 'nam': '5', 'lăm': '5', 'lam': '5', '5': '5',
    'sáu': '6', 'sau': '6', '6': '6',
    'bảy': '7', 'bay': '7', 'bẩy': '7', '7': '7',
    'tám': '8', 'tam': '8', '8': '8',
    'chín': '9', 'chin': '9', '9': '9',
}

# Danh sách chuẩn 20 phòng lưu trú của khách sạn Aurora Grand (Tầng 3: 301-310, Tầng 4: 401-410)
VALID_HOTEL_ROOMS = {
    "301", "302", "303", "304", "305", "306", "307", "308", "309", "310",
    "401", "402", "403", "404", "405", "406", "407", "408", "409", "410"
}


def is_valid_hotel_room(room_number: Optional[str]) -> bool:
    """Kiểm tra xem số phòng có tồn tại hợp lệ trong danh mục phòng lưu trú của khách sạn hay không."""
    if not room_number:
        return False
    return str(room_number).strip() in VALID_HOTEL_ROOMS


def format_invalid_room_reply(room_number: str, is_en: bool = False) -> str:
    """Thông báo chuẩn khi khách nhắc tới số phòng không tồn tại trong hệ thống."""
    if is_en:
        return (
            f"Aurora Grand Hotel does not have room {room_number}. "
            "Our guest rooms are located on Level 3 (rooms 301 to 310) and Level 4 (rooms 401 to 410). "
            "Please double check your room number."
        )
    return (
        f"Dạ khách sạn Aurora Grand hiện không có phòng {room_number} ạ. "
        "Khách sạn chỉ có các phòng lưu trú từ 301 đến 310 tại Tầng 3 và từ 401 đến 410 tại Tầng 4. "
        "Quý khách vui lòng kiểm tra lại số phòng nhé ạ."
    )



def extract_room_number(text: str, is_answering_room: bool = False) -> Optional[str]:
    """
    Bóc tách số phòng linh hoạt và chính xác từ câu nói của khách.
    Hỗ trợ:
      - Câu trả lời trực tiếp: "402", "dạ 402 ạ", "402 em", "402 nha", "là 402"
      - Cụm từ có tiền tố: "phòng 402", "phong 402", "p.402", "p402", "room 402", "số phòng 402"
      - Khẳng định cư trú: "tôi ở 402", "anh ở phòng 402", "mình ở 305", "em ở 402", "phòng của tôi là 402"
      - Lồng ghép trong câu yêu cầu: "Cho anh 2 khăn tắm phòng 402", "phòng 301 bị hỏng điều hòa"
    """
    if not text:
        return None

    clean = text.strip()

    # 1. Câu trả lời ngắn thuần túy số phòng: vd "402", "dạ 402", "402 ạ", "402 nha em", "là 402", "402 nhé"
    standalone = re.search(
        r'^(?:dạ|da|là|la|ở|o|số|so|phòng|phong|room)?\s*([1-9][0-9]{2,3})(?:\s+(?:ạ|a|nha|nhé|nhe|em|ơi|oi|nhá|rora|đó|do|nhé|nhá))*[\s\.\!\?]*$',
        clean,
        re.IGNORECASE
    )
    if standalone:
        return standalone.group(1)

    # 2. Các mẫu cụm từ chứa 'phòng' / 'room' / 'p.' / 'số phòng': vd "phòng 402", "room 402", "p.305", "số phòng của tôi là 402", "phòng em là 301"
    pattern_explicit = re.search(
        r'(?<!\w)(?:phòng|phong|room|p\.|p|số phòng|so phong)\s*(?:number\s*)?(?:(?:của\s+)?(?:tôi|em|anh|chị|mình|khách)\s*)?(?:is|là|la|số|so|#)?\s*([0-9]{3,4})\b',
        clean,
        re.IGNORECASE
    )
    if pattern_explicit:
        return pattern_explicit.group(1)

    # 3. Các mẫu cư trú: "tôi ở 402", "anh ở 402", "chị ở 402", "em ở 402", "mình ở 402", "i am in 402", "staying in 402"
    pattern_stay = re.search(
        r'(?:tôi ở|anh ở|chị ở|em ở|mình ở|toi o|anh o|chi o|em o|minh o|i am in|i\'m in|staying in)\s*(?:phòng|phong|room)?\s*([1-9][0-9]{2,3})\b',
        clean,
        re.IGNORECASE
    )
    if pattern_stay:
        return pattern_stay.group(1)

    # 4. Nhận diện số phòng bằng chữ nói tiếng Việt: "ba lẻ một", "ba lẻ 1", "ba không một", "ba trăm lẻ một", "bốn lẻ hai", "năm linh ba"
    pat_spoken1 = re.search(
        r'(?:phòng|phong|room|p\.|p)?\s*(?:số|so)?\s*\b(một|hai|ba|bốn|tư|năm|sáu|bảy|bẩy|tám|chín|[1-9])\s+(?:trăm\s+)?(?:lẻ|linh|không|khong|le)\s+(một|mốt|hai|ba|bốn|tư|năm|lăm|sáu|bảy|bẩy|tám|chín|[0-9])\b',
        clean,
        re.IGNORECASE
    )
    if pat_spoken1:
        d1 = WORD_TO_DIGIT.get(pat_spoken1.group(1).lower())
        d2 = WORD_TO_DIGIT.get(pat_spoken1.group(2).lower())
        if d1 and d2:
            return f"{d1}0{d2}"

    pat_spoken2 = re.search(
        r'(?<!\w)(?:phòng|phong|room|p\.|p)\s*(?:số|so)?\s*\b(một|hai|ba|bốn|tư|năm|sáu|bảy|bẩy|tám|chín|[1-9])\s+(không|khong|linh|một|hai|ba|bốn|tư|năm|sáu|bảy|bẩy|tám|chín|[0-9])\s+(một|mốt|hai|ba|bốn|tư|năm|lăm|sáu|bảy|bẩy|tám|chín|[0-9])\b',
        clean,
        re.IGNORECASE
    )
    if pat_spoken2:
        d1 = WORD_TO_DIGIT.get(pat_spoken2.group(1).lower())
        d2 = WORD_TO_DIGIT.get(pat_spoken2.group(2).lower())
        d3 = WORD_TO_DIGIT.get(pat_spoken2.group(3).lower())
        if d1 and d2 and d3:
            return f"{d1}{d2}{d3}"

    # 5. Khi đang trong trạng thái chờ khách bổ sung số phòng (is_answering_room=True)
    if is_answering_room:
        # Bắt số 3-4 chữ số trong câu (ngoại trừ các năm dương lịch 2020-2035)
        matches = re.findall(r'\b([1-9][0-9]{2,3})\b', clean)
        for m in matches:
            if not (2020 <= int(m) <= 2035):
                return m

    return None


class SessionMemoryManager:
    """
    Quản lý bộ nhớ hội thoại & trạng thái slot (Số phòng, Ý định chờ) theo Session.
    Hỗ trợ cơ chế 3-Tier Session Reset (Thời gian chờ 30 phút, Ghi đè số phòng, Reset thủ công).
    """

    IDLE_TIMEOUT_SECONDS = 1800  # 30 phút không tương tác mới tự động xóa bộ nhớ phiên (tránh mất xác thực khi dùng menu lâu)
    LLM_CONTEXT_MAX_TURNS = 20  # Giới hạn ngữ cảnh gửi cho LLM (10 cặp hỏi-đáp gần nhất)
    FULL_HISTORY_MAX_TURNS = 500  # Trần an toàn cho toàn bộ lịch sử phiên lưu xuống DB

    def __init__(self):
        # Cache dạng Dict: { session_id: { "chat_history": [...], "room_number": "502", "pending_intent": {...}, "last_active": 1789231 } }
        self._sessions: Dict[str, Dict[str, Any]] = {}

    def _cleanup_expired_sessions(self):
        """Tự động dọn dẹp các session đã quá hạn nhàn rỗi."""
        now = time.time()
        expired_keys = [
            sid
            for sid, sdata in self._sessions.items()
            if now - sdata.get("last_active", now) > self.IDLE_TIMEOUT_SECONDS
        ]
        for sid in expired_keys:
            logger.info(f"[SessionMemory] Session '{sid}' expired after {self.IDLE_TIMEOUT_SECONDS}s idle time.")
            del self._sessions[sid]

    def get_session(self, session_id: str = "default_session") -> Dict[str, Any]:
        """Lấy hoặc khởi tạo mới session data."""
        self._cleanup_expired_sessions()
        now = time.time()

        if session_id not in self._sessions:
            self._sessions[session_id] = {
                "chat_history": [],
                "full_chat_history": [],
                "persisted_turn_count": 0,
                "room_number": None,
                "authenticated_room": None,
                "room_verified_version": None,
                "last_verified_room": None,
                "guest_name": None,
                "pending_intent": None,
                "active_topic": None,
                "last_destination_key": None,
                "language": None,
                "last_active": now,
            }
        else:
            self._sessions[session_id]["last_active"] = now

        return self._sessions[session_id]

    def set_active_topic(self, session_id: str, topic: Optional[str] = None, destination_key: Optional[str] = None):
        """Lưu lại chủ đề đang nói và điểm đến POI gần nhất để duy trì ngữ cảnh nhiều lượt."""
        session = self.get_session(session_id)
        if topic:
            session["active_topic"] = topic
        if destination_key:
            session["last_destination_key"] = destination_key

    def get_active_topic(self, session_id: str) -> Optional[str]:
        """Lấy chủ đề đang được thảo luận trong phiên."""
        return self.get_session(session_id).get("active_topic")

    def get_last_destination_key(self, session_id: str) -> Optional[str]:
        """Lấy POI gần nhất được thảo luận để hỗ trợ câu hỏi chỉ đường nối tiếp."""
        return self.get_session(session_id).get("last_destination_key")

    def add_turn(self, session_id: str, role: str, content: str, language: str = "vi-VN", intent_action: Optional[str] = None):
        """Thêm 1 lượt nói (user/assistant) vào lịch sử phiên trong RAM."""
        session = self.get_session(session_id)
        turn = {
            "role": role,
            "content": content,
            "language": language,
            "intent_action": intent_action,
        }
        session["chat_history"].append(turn)
        full_history = session.setdefault("full_chat_history", [])
        full_history.append(turn)
        if len(full_history) > self.FULL_HISTORY_MAX_TURNS:
            overflow = len(full_history) - self.FULL_HISTORY_MAX_TURNS
            session["full_chat_history"] = full_history[overflow:]
            session["persisted_turn_count"] = max(0, session.get("persisted_turn_count", 0) - overflow)

        log_ai_dialog_turn(
            session_id=session_id,
            role=role,
            content=content,
            room_number=session.get("last_verified_room"),
            language=language,
            intent_action=intent_action,
        )

        # Giữ tối đa 20 lượt nói gần nhất (10 cặp câu hỏi-đáp) cho ngữ cảnh LLM
        if len(session["chat_history"]) > self.LLM_CONTEXT_MAX_TURNS:
            session["chat_history"] = session["chat_history"][-self.LLM_CONTEXT_MAX_TURNS:]

    def get_full_history(self, session_id: str = "default_session") -> List[Dict[str, Any]]:
        """Lấy toàn bộ lịch sử hội thoại chưa cắt bớt để lưu trữ vào CSDL."""
        session = self._sessions.get(session_id)
        if not session:
            return []
        return session.get("full_chat_history") or session.get("chat_history", [])

    async def flush_session_to_db(self, db, session_id: str) -> bool:
        """
        Đóng gói toàn bộ hội thoại trong RAM của session và ghi xuống PostgreSQL một lần duy nhất (End-of-Session Bulk Persistence).
        Tiết kiệm tài nguyên DB, không gây độ trễ trong lúc robot đang hội thoại trực tiếp.
        """
        session = self._sessions.get(session_id)
        if not session:
            logger.info(f"[SessionMemory DB Flush] No active RAM session for '{session_id}', skipping flush.")
            return False

        full_history = session.get("full_chat_history") or session.get("chat_history", [])
        if not full_history:
            logger.info(f"[SessionMemory DB Flush] Session '{session_id}' has empty chat history, skipping flush.")
            return False

        try:
            from app.models.chat_session import ChatSession, ChatMessage
            from sqlalchemy.future import select

            result = await db.execute(select(ChatSession).where(ChatSession.id == session_id))
            db_session = result.scalars().first()

            room_num = session.get("last_verified_room")
            guest_name = session.get("guest_name")

            if not db_session:
                db_session = ChatSession(
                    id=session_id,
                    room_number=room_num,
                    guest_name=guest_name,
                    is_active=False,
                )
                db.add(db_session)
                await db.flush()
            else:
                db_session.room_number = room_num
                if guest_name:
                    db_session.guest_name = guest_name
                db_session.is_active = False

            persisted_count = max(0, int(session.get("persisted_turn_count", 0)))
            if persisted_count == 0:
                existing_res = await db.execute(
                    select(ChatMessage.text, ChatMessage.sender)
                    .where(ChatMessage.session_id == session_id)
                    .order_by(ChatMessage.id.asc())
                )
                existing_rows = list(existing_res.all())
                if existing_rows:
                    matched_prefix = 0
                    for idx, (db_text, db_sender) in enumerate(existing_rows):
                        if idx >= len(full_history):
                            break
                        item = full_history[idx]
                        if item.get("content", "") == db_text and item.get("role", "user") == db_sender:
                            matched_prefix = idx + 1
                        else:
                            break
                    persisted_count = matched_prefix

            pending_turns = full_history[persisted_count:]
            new_db_messages = [
                ChatMessage(
                    session_id=session_id,
                    sender=item.get("role", "user"),
                    text=item.get("content", ""),
                    language=item.get("language", "vi-VN"),
                    intent_action=item.get("intent_action"),
                )
                for item in pending_turns
                if (item.get("content") or "").strip()
            ]

            if new_db_messages:
                db.add_all(new_db_messages)
                await db.commit()
                logger.info(f"[SessionMemory DB Flush] Successfully bulk saved {len(new_db_messages)} messages for session '{session_id}' to PostgreSQL.")
            else:
                await db.commit()
                logger.info(f"[SessionMemory DB Flush] All messages for session '{session_id}' were already synced.")

            session["persisted_turn_count"] = len(full_history)
            return True
        except Exception as e:
            logger.error(f"[SessionMemory DB Flush Error] Failed to persist session '{session_id}': {e}")
            await db.rollback()
            return False

    async def save_turn_to_db(self, db, session_id: str, role: str, content: str, language: str = "vi-VN"):
        """[Deprecated] Lưu lẻ 1 lượt hội thoại vào DB. Nên dùng flush_session_to_db khi kết thúc phiên."""
        try:
            from app.models.chat_session import ChatSession, ChatMessage
            from sqlalchemy.future import select

            result = await db.execute(select(ChatSession).where(ChatSession.id == session_id))
            db_session = result.scalars().first()

            verified_room = self._sessions.get(session_id, {}).get("last_verified_room")
            if not db_session:
                db_session = ChatSession(
                    id=session_id,
                    room_number=verified_room,
                    is_active=True,
                )
                db.add(db_session)
                await db.flush()

            if verified_room and db_session.room_number != verified_room:
                db_session.room_number = verified_room

            msg = ChatMessage(
                session_id=session_id,
                sender=role,
                text=content,
                language=language,
            )
            db.add(msg)
            await db.commit()
            logger.info(f"[SessionMemory DB] Persisted chat message ({role}) for session '{session_id}'")
        except Exception as e:
            logger.error(f"[SessionMemory DB Error] {e}")

    def get_history(self, session_id: str = "default_session") -> List[Dict[str, str]]:
        """Lấy danh sách lịch sử hội thoại."""
        session = self.get_session(session_id)
        return session.get("chat_history", [])

    def get_room_number(self, session_id: str = "default_session") -> Optional[str]:
        """Return the room being discussed, which may still need verification."""
        session = self.get_session(session_id)
        return session.get("room_number")

    def set_room_number(self, session_id: str, room_number: Optional[str]) -> bool:
        """
        Cập nhật và lưu số phòng vào phiên hội thoại (Session Memory).
        Số phòng này được ghi nhớ xuyên suốt toàn bộ phiên nói chuyện đến khi hết phiên hoặc đổi phòng.
        Returns True nếu số phòng thay đổi.
        """
        if not room_number:
            return False

        clean_room = str(room_number).strip()
        # Chặn tuyệt đối không lưu phòng không tồn tại vào phiên hội thoại
        if not is_valid_hotel_room(clean_room):
            logger.warning(f"[SessionMemory] Refusing to set non-existent room '{clean_room}' in session '{session_id}'")
            return False

        session = self.get_session(session_id)
        old_room = session.get("room_number")

        if clean_room != old_room:
            logger.info(f"[SessionMemory] Room set/updated in session '{session_id}': {old_room} -> {clean_room}")
            session["room_number"] = clean_room
            return True

        return False

    def get_authenticated_room(self, session_id: str = "default_session") -> Optional[str]:
        """Trả về số phòng đã xác thực PIN thành công trong phiên (hoặc None)."""
        session = self._sessions.get(session_id)
        if not session:
            return None
        return session.get("authenticated_room")

    def is_room_authenticated(self, session_id: str = "default_session", room_number: Optional[str] = None) -> bool:
        """Kiểm tra xem phòng đã được xác thực PIN trong session hay chưa."""
        session = self.get_session(session_id)
        auth_room = session.get("authenticated_room")
        if not auth_room:
            return False
        if room_number:
            return str(auth_room).strip() == str(room_number).strip()
        return True

    def set_room_authenticated(self, session_id: str, room_number: str, room_updated_at):
        """Đánh dấu phòng đã xác thực PIN thành công trong session."""
        session = self.get_session(session_id)
        clean = str(room_number).strip()
        session["authenticated_room"] = clean
        session["room_verified_version"] = room_updated_at
        session["last_verified_room"] = clean
        logger.info(f"[SessionMemory] Room '{clean}' authenticated in session '{session_id}'")

    def clear_room_authentication(self, session_id: str = "default_session"):
        """Xóa trạng thái xác thực PIN phòng trong session."""
        session = self._sessions.get(session_id)
        if not session:
            return
        room = session["authenticated_room"]
        session["authenticated_room"] = None
        session["room_verified_version"] = None
        if session["room_number"] == room:
            session["room_number"] = None
            session["pending_intent"] = None

    def discard_unverified_room(self, session_id: str, room_number: str):
        session = self._sessions.get(session_id)
        if session and session["room_number"] == room_number and session["authenticated_room"] != room_number:
            session["room_number"] = session["authenticated_room"]
            session["pending_intent"] = None

    def clear_unverified_room(self, session_id: str = "default_session"):
        """Đảm bảo số phòng chưa xác thực PIN không bị lưu dính sang các lượt hội thoại sau."""
        session = self._sessions.get(session_id)
        if session and session.get("room_number") != session.get("authenticated_room"):
            session["room_number"] = session.get("authenticated_room")

    async def validate_room_session(self, db, session_id: str, *, lock: bool = False) -> Optional[str]:
        """Confirm that the session still belongs to the same occupied room stay."""
        from sqlalchemy import select
        from app.models.hotel import Room

        self._cleanup_expired_sessions()
        session = self._sessions.get(session_id)
        if not session or not session["authenticated_room"]:
            return None
        room = session["authenticated_room"]
        version = session["room_verified_version"]
        query = select(Room.status, Room.updated_at).where(Room.room_number == room)
        if lock:
            query = query.with_for_update()
        state = (await db.execute(query)).one_or_none()
        if (self._sessions.get(session_id) is not session
                or session["authenticated_room"] != room or session["room_verified_version"] != version):
            return None
        if state != ("OCCUPIED", version):
            self.clear_room_authentication(session_id)
            return None
        return room

    def revoke_room_sessions(self, room_number: str, current_version):
        for session_id, session in self._sessions.items():
            if session["authenticated_room"] == room_number and session["room_verified_version"] != current_version:
                self.clear_room_authentication(session_id)

    def get_pending_intent(self, session_id: str = "default_session") -> Optional[Dict[str, Any]]:
        """Lấy ý định dịch vụ đang chờ bổ sung số phòng."""
        session = self.get_session(session_id)
        return session.get("pending_intent")

    def set_pending_intent(self, session_id: str, intent_data: Optional[Dict[str, Any]]):
        """Lưu ý định dịch vụ đang chờ khách cung cấp số phòng."""
        session = self.get_session(session_id)
        session["pending_intent"] = intent_data
        if intent_data:
            logger.info(f"[SessionMemory] Saved pending service intent for session '{session_id}': {intent_data.get('action')}")
        else:
            logger.info(f"[SessionMemory] Cleared pending intent for session '{session_id}'")

    def clear_pending_intent(self, session_id: str = "default_session"):
        """Xóa ý định dịch vụ chờ sau khi đã xử lý xong hoặc tạo ticket."""
        session = self.get_session(session_id)
        session["pending_intent"] = None

    def get_language(self, session_id: str = "default_session") -> Optional[str]:
        """Lấy ngôn ngữ giao tiếp đã được lưu cho phiên (nếu có)."""
        session = self.get_session(session_id)
        return session.get("language")

    def set_language(self, session_id: str, language: str):
        """Cập nhật ngôn ngữ giao tiếp cho phiên hội thoại (VD: 'English', 'Tiếng Việt')."""
        if not language:
            return
        clean_lang = str(language).strip()
        session = self.get_session(session_id)
        session["language"] = clean_lang
        logger.info(f"[SessionMemory] Session '{session_id}' language set to '{clean_lang}'")

    def reset_session(self, session_id: str = "default_session"):
        """Xoá sạch bộ nhớ phiên (Dùng khi bấm nút Khách Mới / Đổi Phòng)."""
        if session_id in self._sessions:
            del self._sessions[session_id]
            logger.info(f"[SessionMemory] Session '{session_id}' manually reset.")

    async def get_all_db_sessions(self, db) -> List[Dict[str, Any]]:
        """Lấy danh sách các phiên hội thoại (Chat Sessions) đã lưu trong PostgreSQL."""
        from app.models.chat_session import ChatSession
        from sqlalchemy.future import select

        result = await db.execute(select(ChatSession).order_by(ChatSession.updated_at.desc()))
        sessions = result.scalars().all()
        return [
            {
                "id": s.id,
                "room_number": s.room_number,
                "guest_name": s.guest_name,
                "is_active": s.is_active,
                "created_at": s.created_at.isoformat() if s.created_at else None,
                "updated_at": s.updated_at.isoformat() if s.updated_at else None,
            }
            for s in sessions
        ]

    async def get_db_session_messages(self, db, session_id: str) -> List[Dict[str, Any]]:
        """Lấy chi tiết danh sách tin nhắn hội thoại của một phiên từ PostgreSQL."""
        from app.models.chat_session import ChatMessage
        from sqlalchemy.future import select

        result = await db.execute(select(ChatMessage).where(ChatMessage.session_id == session_id).order_by(ChatMessage.id.asc()))
        messages = result.scalars().all()
        return [
            {
                "id": m.id,
                "session_id": m.session_id,
                "sender": m.sender,
                "text": m.text,
                "language": m.language,
                "intent_action": m.intent_action,
                "created_at": m.created_at.isoformat() if m.created_at else None,
            }
            for m in messages
        ]

    async def background_save_turn(self, session_id: str, user_turn: str, ai_turn: str, lang_code: str):
        """Lưu lượt hội thoại vào PostgreSQL trong nền, không chặn thời gian phản hồi của Robot."""
        try:
            from app.core.database import AsyncSessionLocal
            async with AsyncSessionLocal() as bg_db:
                await self.save_turn_to_db(bg_db, session_id, "user", user_turn, language=lang_code)
                await self.save_turn_to_db(bg_db, session_id, "assistant", ai_turn, language=lang_code)
        except Exception as e:
            logger.warning(f"[SessionMemory Background Save Error] {e}")


# Singleton instance toàn hệ thống
session_manager = SessionMemoryManager()
