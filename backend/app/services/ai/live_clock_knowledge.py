"""Live System Clock knowledge & <1ms Fast-Path matcher for HCRobot AI Concierge.

Provides:
1. Instant, accurate spoken replies when guests ask about the current time, date,
   day of week, month/year, or active hotel timezone — always reflecting Admin's
   configured System Timezone (`system_settings_service`).
2. Strict false-positive guards so hotel operating-hour questions ("hồ bơi mấy giờ mở cửa?",
   "what time is check-out?", "is the restaurant still open?") are NOT hijacked as bare
   clock queries; instead they flow to RAG/LLM enriched with the live clock prompt block.
3. Cache-bypass helper (`is_time_sensitive_prompt`) so Redis AI Cache never serves stale
   clock answers or outdated "is it open right now?" responses.
"""

from __future__ import annotations

import re
from datetime import datetime
from typing import Any, Dict, Optional, Tuple

from app.services.system_settings_service import (
    get_system_now,
    get_system_settings,
    get_system_timezone,
)

_VI_WEEKDAYS = [
    "Thứ Hai",
    "Thứ Ba",
    "Thứ Tư",
    "Thứ Năm",
    "Thứ Sáu",
    "Thứ Bảy",
    "Chủ Nhật",
]

_EN_WEEKDAYS = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
]

_EN_MONTHS = [
    "",
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
]

# Non-clock contexts where "mấy giờ" / "what time" / "today" refers to hotel services,
# facility schedules, weather, alarms, flights, or orders rather than asking the clock.
_NON_CLOCK_CONTEXT_RE = re.compile(
    r"(?:"
    r"check[\s-]?in|check[\s-]?out|nhận\s*phòng|nhan\s*phong|trả\s*phòng|tra\s*phong|"
    r"ăn\s*sáng|an\s*sang|ăn\s*trưa|an\s*trua|ăn\s*tối|an\s*toi|bữa\s*sáng|bua\s*sang|"
    r"breakfast|lunch|dinner|buffet|nhà\s*hàng|nha\s*hang|restaurant|"
    r"hồ\s*bơi|ho\s*boi|bể\s*bơi|be\s*boi|\bpool\b|swimming|"
    r"\bgym\b|fitness|\bspa\b|massage|\bbar\b|lounge|cafe|cà\s*phê|ca\s*phe|karaoke|"
    r"báo\s*thức|bao\s*thuc|wake[\s-]?up|alarm|đánh\s*thức|danh\s*thuc|"
    r"mở\s*cửa|mo\s*cua|đóng\s*cửa|dong\s*cua|còn\s*mở|con\s*mo|còn\s*phục\s*vụ|con\s*phuc\s*vu|"
    r"\bopen(?:ing|s)?\b|\bclos(?:e|es|ing|ed)\b|still\s+open|operating\s+hours|opening\s+hours|"
    r"thời\s*tiết|thoi\s*tiet|\bweather\b|nhiệt\s*độ|nhiet\s*do|dự\s*báo|du\s*bao|trời\s*có\s*mưa|\brain(?:ing)?\b|"
    r"sân\s*bay|san\s*bay|chuyến\s*bay|chuyen\s*bay|\bflight\b|\bairport\b|\btaxi\b|shuttle|"
    r"đặt\s*xe|dat\s*xe|đặt\s*món|dat\s*mon|gọi\s*món|goi\s*mon|đơn\s*hàng|don\s*hang|\border\b|"
    r"dọn\s*phòng|don\s*phong|giặt|giat|hành\s*lý|hanh\s*ly|sửa\s*chữa|sua\s*chua|"
    r"mất\s*bao\s*lâu|mat\s*bao\s*lau|mất\s*mấy\s*giờ|mat\s*may\s*gio|bao\s*nhiêu\s*tiền|bao\s*nhieu\s*tien|"
    r"how\s+long|how\s+much|how\s+far|"
    r"sự\s*kiện|su\s*kien|\bevent\b|khuyến\s*mãi|khuyen\s*mai|ưu\s*đãi|uu\s*dai|thực\s*đơn|thuc\s*don|\bmenu\b"
    r")",
    re.IGNORECASE,
)

# Direct time-of-day queries (VI + EN)
_ASK_TIME_RE = re.compile(
    r"(?:"
    r"(?:bây\s*giờ|bay\s*gio|hiện\s*tại|hien\s*tai|giờ\s*này|gio\s*nay|lúc\s*này|luc\s*nay|hiện\s*giờ|hien\s*gio|giờ\s+là|gio\s+la)"
    r"(?:\s+là|\s+la|\s+đang\s+là|\s+dang\s+la)?\s*(?:mấy\s*giờ|may\s*gio|mấy\s*h|may\s*h)|"
    r"(?:mấy\s*giờ|may\s*gio)(?:\s+(?:rồi|roi|rùi|rui|bây\s*giờ|bay\s*gio|hiện\s*tại|hien\s*tai|nhỉ|nhi|nhé|nhe|ạ|a|em|ơi|oi|rora|robot|bạn|ban|vậy|vay|thế|the|ta|nha)){0,4}\s*$|"
    r"(?:cho\s+(?:tôi|toi|mình|minh|anh|chị|chi)\s+(?:hỏi|hoi|biết|biet)|hỏi\s+chút|xem\s+giúp|em\s+ơi|rora\s+ơi|robot\s+ơi).*?(?:mấy\s*giờ|may\s*gio|giờ\s*hiện\s*tại|gio\s*hien\s*tai|thời\s*gian\s*hiện\s*tại|thoi\s*gian\s*hien\s*tai)|"
    r"\b(?:giờ\s*hiện\s*tại|gio\s*hien\s*tai|thời\s*gian\s*hiện\s*tại|thoi\s*gian\s*hien\s*tai|thời\s*gian\s*bây\s*giờ|thoi\s*gian\s*bay\s*gio|giờ\s*bây\s*giờ|gio\s*bay\s*gio|đồng\s*hồ\s*(?:bây\s*giờ|hiện\s*tại|mấy\s*giờ)|dong\s*ho\s*(?:bay\s*gio|hien\s*tai|may\s*gio))\b|"
    r"\bwhat(?:'s|\s+is)?\s+(?:the\s+)?(?:current\s+|local\s+)?time(?:\s+(?:is\s+it|now|right\s+now|here))?\b|"
    r"\bwhat\s+time\s+(?:is\s+it|it\s+is)(?:\s+(?:now|right\s+now|here))?\b|"
    r"\b(?:tell\s+me|check|give\s+me|know)\s+(?:what\s+)?the\s+(?:current\s+|local\s+)?time\b|"
    r"\b(?:do\s+you\s+have|got)\s+the\s+time\b|"
    r"\b(?:current|local)\s+time\b"
    r")",
    re.IGNORECASE,
)

# Direct date / day-of-week / month / year queries (VI + EN)
_ASK_DATE_RE = re.compile(
    r"(?:"
    r"(?:hôm\s*nay|hom\s*nay|bữa\s*nay|bua\s*nay|ngày\s*hôm\s*nay|ngay\s*hom\s*nay|hiện\s*tại|hien\s*tai|bây\s*giờ|bay\s*gio)"
    r"(?:\s+là|\s+la)?\s*(?:ngày\s*mấy|ngay\s*may|ngày\s*bao\s*nhiêu|ngay\s*bao\s*nhieu|mùng\s*mấy|mung\s*may|tháng\s*mấy|thang\s*may|năm\s*mấy|nam\s*may|năm\s*bao\s*nhiêu|nam\s*bao\s*nhieu)|"
    r"\b(?:ngày\s*mấy|ngay\s*may|ngày\s*bao\s*nhiêu|ngay\s*bao\s*nhieu|ngày\s*tháng\s*(?:hôm\s*nay|hiện\s*tại)|ngay\s*thang\s*(?:hom\s*nay|hien\s*tai)|lịch\s*hôm\s*nay|lich\s*hom\s*nay)\b|"
    r"\bwhat(?:'s|\s+is)?\s+(?:today'?s\s+date|the\s+(?:current\s+)?date(?:\s+today)?)\b|"
    r"\bwhat\s+date\s+is\s+(?:it|today)\b|"
    r"\btoday'?s\s+date\b|"
    r"\bcurrent\s+date\b|"
    r"\bwhat\s+(?:month|year)\s+is\s+(?:it|this)\b"
    r")",
    re.IGNORECASE,
)

_ASK_WEEKDAY_RE = re.compile(
    r"(?:"
    r"(?:hôm\s*nay|hom\s*nay|bữa\s*nay|bua\s*nay)?\s*(?:là\s+|la\s+)?(?:thứ\s*mấy|thu\s*may)(?:\s+(?:rồi|roi|nhỉ|nhi|ạ|a|em|rora))?|"
    r"\bwhat\s+day(?:\s+of\s+the\s+week)?\s+is\s+(?:it|today)\b|"
    r"\bwhat(?:'s|\s+is)\s+(?:today|the\s+day\s+today)\b"
    r")",
    re.IGNORECASE,
)

# Direct timezone queries (VI + EN)
_ASK_TIMEZONE_RE = re.compile(
    r"(?:"
    r"(?:múi\s*giờ|mui\s*gio)(?:\s+(?:nào|nao|mấy|may|hiện\s*tại|hien\s*tai|ở\s*đây|o\s*day|hệ\s*thống|he\s*thong|khách\s*sạn|khach\s*san|việt\s*nam|viet\s*nam))?|"
    r"\b(?:giờ\s*địa\s*phương|gio\s*dia\s*phuong)\b|"
    r"\b(?:what|which|current|local)\s+time\s?zone\b|"
    r"\btime\s?zone\s+(?:here|now|is\s+it)\b|"
    r"\butc\s+offset\b"
    r")",
    re.IGNORECASE,
)

# Broader time-sensitivity detector used to bypass Redis AI Cache
_TIME_SENSITIVE_CACHE_BYPASS_RE = re.compile(
    r"(?:"
    r"mấy\s*giờ|may\s*gio|bây\s*giờ|bay\s*gio|hiện\s*tại|hien\s*tai|lúc\s*này|luc\s*nay|"
    r"hôm\s*nay|hom\s*nay|thứ\s*mấy|thu\s*may|ngày\s*mấy|ngay\s*may|ngày\s*bao\s*nhiêu|ngay\s*bao\s*nhieu|"
    r"múi\s*giờ|mui\s*gio|giờ\s*địa\s*phương|gio\s*dia\s*phuong|còn\s*mở|con\s*mo|đang\s*mở|dang\s*mo|"
    r"\bwhat\s+time\b|\bcurrent\s+time\b|\blocal\s+time\b|\bright\s+now\b|\bcurrently\b|"
    r"\btoday\b|\bwhat\s+day\b|\bwhat\s+date\b|\btime\s?zone\b|\bstill\s+open\b|\bopen\s+now\b"
    r")",
    re.IGNORECASE,
)


def _format_utc_offset(now: datetime) -> str:
    offset = now.utcoffset()
    if offset is None:
        return "UTC+00:00"
    total_minutes = int(offset.total_seconds() // 60)
    sign = "+" if total_minutes >= 0 else "-"
    abs_minutes = abs(total_minutes)
    hours, minutes = divmod(abs_minutes, 60)
    return f"UTC{sign}{hours:02d}:{minutes:02d}"


def _vi_period_of_day(hour: int) -> str:
    if 0 <= hour < 5:
        return "rạng sáng"
    if 5 <= hour < 11:
        return "sáng"
    if 11 <= hour < 14:
        return "trưa"
    if 14 <= hour < 18:
        return "chiều"
    if 18 <= hour < 22:
        return "tối"
    return "đêm"


def _format_vi_spoken_time(now: datetime) -> str:
    period = _vi_period_of_day(now.hour)
    if now.minute == 0:
        return f"{now.hour} giờ đúng ({period})"
    return f"{now.hour} giờ {now.minute:02d} phút {period}"


def _format_en_spoken_time(now: datetime) -> str:
    hour12 = now.hour % 12 or 12
    ampm = "AM" if now.hour < 12 else "PM"
    return f"{hour12}:{now.minute:02d} {ampm}"


def _format_vi_date(now: datetime) -> str:
    weekday = _VI_WEEKDAYS[now.weekday()]
    return f"{weekday}, ngày {now.day:02d} tháng {now.month:02d} năm {now.year}"


def _format_en_date(now: datetime) -> str:
    weekday = _EN_WEEKDAYS[now.weekday()]
    month = _EN_MONTHS[now.month]
    return f"{weekday}, {month} {now.day}, {now.year}"


def get_live_clock_variables(now: Optional[datetime] = None, tz_name: Optional[str] = None) -> Dict[str, str]:
    """Return live clock template tokens in both Vietnamese and English."""
    current = now or get_system_now()
    tz_id = tz_name or get_system_timezone()
    offset_str = _format_utc_offset(current)
    return {
        "current_time_vi": _format_vi_spoken_time(current),
        "current_time_en": _format_en_spoken_time(current),
        "current_time_24h": current.strftime("%H:%M"),
        "current_date_vi": _format_vi_date(current),
        "current_date_en": _format_en_date(current),
        "current_weekday_vi": _VI_WEEKDAYS[current.weekday()],
        "current_weekday_en": _EN_WEEKDAYS[current.weekday()],
        "system_timezone": tz_id,
        "utc_offset": offset_str,
    }


def render_live_clock_placeholders(text: str, now: Optional[datetime] = None, tz_name: Optional[str] = None) -> str:
    """Replace `{current_time_vi}`, `{current_date_vi}`, `{system_timezone}`, etc. in scenario templates."""
    if not text or "{" not in text:
        return text
    values = get_live_clock_variables(now=now, tz_name=tz_name)
    rendered = text
    for key, val in values.items():
        rendered = rendered.replace("{" + key + "}", val)
    return rendered


def is_time_sensitive_prompt(prompt: Optional[str]) -> bool:
    """Return True if the guest prompt depends on live clock/date so AI cache must be bypassed."""
    if not prompt or not prompt.strip():
        return False
    return bool(_TIME_SENSITIVE_CACHE_BYPASS_RE.search(prompt))


def match_live_time_query(
    prompt: str,
    lang_code: str = "vi-VN",
    *,
    append_followup: bool = True,
    now: Optional[datetime] = None,
    tz_name: Optional[str] = None,
) -> Optional[Tuple[str, str, str, str, Dict[str, Any]]]:
    """Match direct guest questions about current time, date, weekday, or timezone (<1ms).

    Returns `(reply, lang_name, lang_code, action_type, action_payload)` or `None`.
    """
    if not prompt or not prompt.strip():
        return None

    clean = re.sub(r"[\?\.\,\!\:\;]", " ", prompt.lower()).strip()
    clean = re.sub(r"\s+", " ", clean)
    if not clean:
        return None

    # Do not hijack facility hours, wake-up alarms, weather, or service requests.
    if _NON_CLOCK_CONTEXT_RE.search(clean):
        return None

    ask_time = bool(_ASK_TIME_RE.search(clean))
    ask_date = bool(_ASK_DATE_RE.search(clean))
    ask_weekday = bool(_ASK_WEEKDAY_RE.search(clean))
    ask_tz = bool(_ASK_TIMEZONE_RE.search(clean))

    if not (ask_time or ask_date or ask_weekday or ask_tz):
        return None

    current = now or get_system_now()
    active_tz = tz_name or get_system_timezone()
    offset_str = _format_utc_offset(current)
    is_en = lang_code == "en-US"
    lang_name = "English" if is_en else "Tiếng Việt"

    if is_en:
        time_str = _format_en_spoken_time(current)
        date_str = _format_en_date(current)
        tz_label = f"{active_tz}, {offset_str}"
        if ask_tz:
            reply = (
                f"The hotel system is currently using the {active_tz} ({offset_str}) timezone. "
                f"The current time is {time_str} on {date_str}."
            )
        elif ask_time and (ask_date or ask_weekday):
            reply = f"It is currently {time_str} on {date_str} ({tz_label})."
        elif ask_time:
            reply = f"It is currently {time_str} ({tz_label})."
        else:
            reply = f"Today is {date_str} (local time {time_str}, {tz_label})."

        if append_followup:
            reply += " How else may I assist you today?"
    else:
        time_str = _format_vi_spoken_time(current)
        date_str = _format_vi_date(current)
        if active_tz == "Asia/Ho_Chi_Minh":
            tz_note_short = "theo giờ Việt Nam"
            tz_note_full = f"{active_tz} ({offset_str} - giờ Việt Nam)"
        else:
            tz_note_short = f"theo múi giờ hệ thống {active_tz} ({offset_str})"
            tz_note_full = f"{active_tz} ({offset_str})"

        if ask_tz:
            reply = (
                f"Dạ hệ thống khách sạn hiện đang sử dụng múi giờ {tz_note_full}. "
                f"Bây giờ là {time_str}, {date_str} ạ."
            )
        elif ask_time and (ask_date or ask_weekday):
            reply = f"Dạ hiện tại là {time_str}, {date_str} ({tz_note_short}) ạ."
        elif ask_time:
            reply = f"Dạ hiện tại là {time_str} ({tz_note_short}) ạ."
        else:
            reply = f"Dạ hôm nay là {date_str}, hiện tại là {time_str} ({tz_note_short}) ạ."

        if append_followup:
            reply += " Quý khách cần Rora hỗ trợ thêm thông tin hay dịch vụ nào không ạ?"

    return (
        reply,
        lang_name,
        lang_code,
        "current_time",
        {
            "eye_expression": "happy",
            "system_timezone": active_tz,
            "current_time_iso": current.isoformat(),
        },
    )


def build_live_clock_prompt_block(lang_code: str = "vi-VN") -> str:
    """Build dynamic live clock + property profile block for LLM system prompts."""
    current = get_system_now()
    cfg = get_system_settings()
    hotel_name = cfg.get("hotel_name") or "Aurora Grand Hotel"
    hotel_address = cfg.get("address") or "5 Truong Sa Street, Ngu Hanh Son Ward, Da Nang, Vietnam"
    active_tz = cfg.get("system_timezone") or get_system_timezone()
    offset_str = _format_utc_offset(current)

    if lang_code == "en-US":
        return (
            "[LIVE SYSTEM CLOCK & PROPERTY PROFILE]:\n"
            f"- Hotel Name: {hotel_name}\n"
            f"- Hotel Address: {hotel_address}\n"
            f"- Current System Time: {_format_en_spoken_time(current)} ({current.strftime('%H:%M')} 24h)\n"
            f"- Current Date & Day: {_format_en_date(current)}\n"
            f"- Active System Timezone: {active_tz} ({offset_str})\n"
            "- RULE: Always use this exact live time, date, day of week, and timezone when answering "
            "what time/date it is, checking whether any hotel facility (pool, restaurant, breakfast, "
            "gym, spa, bar, check-in/check-out) is currently open or closed, or calculating time remaining."
        )

    return (
        "[ĐỒNG HỒ HỆ THỐNG THỜI GIAN THỰC & THÔNG TIN KHÁCH SẠN]:\n"
        f"- Tên khách sạn: {hotel_name}\n"
        f"- Địa chỉ khách sạn: {hotel_address}\n"
        f"- Thời gian hiện tại: {_format_vi_spoken_time(current)} ({current.strftime('%H:%M')})\n"
        f"- Ngày & Thứ hôm nay: {_format_vi_date(current)}\n"
        f"- Múi giờ hệ thống đang áp dụng: {active_tz} ({offset_str})\n"
        "- QUY TẮC: Luôn dựa vào thời gian, thứ, ngày tháng và múi giờ thực tế này khi khách hỏi "
        "mấy giờ rồi, hôm nay thứ mấy/ngày bao nhiêu, múi giờ hiện tại, hoặc kiểm tra xem tiện ích "
        "khách sạn (hồ bơi, nhà hàng, ăn sáng, gym, spa, bar, check-in/check-out) lúc này còn mở cửa hay không."
    )
