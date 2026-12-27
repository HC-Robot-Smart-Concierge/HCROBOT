"""Shared text preparation, rate normalization and warm-up phrases for VieNeu."""

import re


def clean_text_for_tts(text: str) -> str:
    """Strip markdown/emoji/music glyphs and normalize time/punctuation so speech sounds natural."""
    if not text:
        return ""
    t = re.sub(r"[*#_`\[\]()~<>\"'“”‘’]", "", text)
    # Strip both supplementary emojis (🎵) and BMP dingbats/music notes (♪ ♫ ♬ ✨) before synthesis.
    t = re.sub(r"[\U00010000-\U0010ffff\u2600-\u27bf]", "", t)
    t = re.sub(r"^[\s*•\-–—]+\s*", "", t, flags=re.MULTILINE)
    vi = is_vietnamese(t)
    t = re.sub(r"\s*&\s*", " và " if vi else " and ", t)
    if vi:
        t = re.sub(
            r"\b(\d{1,2}):(\d{2})\s*[-–—]\s*(\d{1,2}):(\d{2})\b",
            lambda m: (
                f"từ {int(m.group(1))} giờ"
                + (f" {int(m.group(2))} phút" if int(m.group(2)) > 0 else "")
                + f" đến {int(m.group(3))} giờ"
                + (f" {int(m.group(4))} phút" if int(m.group(4)) > 0 else "")
            ),
            t,
        )
        t = re.sub(
            r"\b(\d{1,2}):(\d{2})\b",
            lambda m: f"{int(m.group(1))} giờ" + (f" {int(m.group(2))} phút" if int(m.group(2)) > 0 else ""),
            t,
        )
    t = re.sub(r"\s*[—–]\s*", ", ", t)
    t = re.sub(r":\s*", ", ", t)
    t = re.sub(r"\s*;\s*", ", ", t)
    t = re.sub(r"\.{2,}", ".", t)
    t = re.sub(r"!{2,}", "!", t)
    t = re.sub(r"\?{2,}", "?", t)
    return re.sub(r"\s+", " ", t).strip()


def rate_float_to_percentage(rate: float) -> str:
    """Convert float speech rate (0.5 - 2.0) into a signed percentage string."""
    clamped = max(0.5, min(2.0, float(rate)))
    diff = round((clamped - 1.0) * 100)
    return f"+{diff}%" if diff >= 0 else f"{diff}%"


def is_vietnamese(text: str) -> bool:
    """Check whether input text appears to be Vietnamese."""
    if not text:
        return True
    if re.search(
        r"[àáảãạâầấẩẫậăằắẳẵặèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]",
        text,
        re.IGNORECASE,
    ):
        return True
    vi_words = [
        r"\bdạ\b", r"\bem\b", r"\banh\b", r"\bchị\b",
        r"\bquý khách\b", r"\bphòng\b", r"\bkhách sạn\b", r"\bạ\b",
    ]
    return any(re.search(w, text, re.IGNORECASE) for w in vi_words)


def common_warmup_phrases(target_vi: str, target_en: str):
    return [
        # Generate both wait cues before other dialogue can occupy the local engine.
        ("Dạ đợi em một tí nhé ạ.", "vi-VN", target_vi),
        ("Please wait a moment.", "en-US", target_en),
        ("Quý khách vui lòng nói xác nhận hoặc hủy ạ.", "vi-VN", target_vi),
        ("Please say confirm or cancel.", "en-US", target_en),
        ("Dạ đợi em một tí ạ.", "vi-VN", target_vi),
        ("Dạ vâng, em có thể hỗ trợ gì thêm cho quý khách ạ?", "vi-VN", target_vi),
        ("Quý khách có muốn em hỗ trợ gì thêm không ạ?", "vi-VN", target_vi),
        ("Would you like any further assistance?", "en-US", target_en),
        ("Dạ em có thể hỗ trợ thêm gì cho quý khách nữa không ạ?", "vi-VN", target_vi),
        ("Quý khách có cần em hỗ trợ thêm gì cho quý khách nữa không ạ?", "vi-VN", target_vi),
        ("You are welcome! How may I assist you further?", "en-US", target_en),
        ("Dạ vâng, Rora rất vui được hỗ trợ quý khách! Quý khách dành chút thời gian đánh giá dịch vụ giúp em nhé ạ.", "vi-VN", target_vi),
        ("Rora is delighted to assist you! Please take a quick moment to rate our service.", "en-US", target_en),
        ("Dạ, đây là danh bạ hotline các hãng taxi uy tín tại Đà Nẵng ạ.", "vi-VN", target_vi),
        ("Dạ em đã hủy yêu cầu đặt xe. Quý khách cần em hỗ trợ gì thêm không ạ?", "vi-VN", target_vi),
        ("Rora cảm ơn quý khách! Quý khách chấm điểm dịch vụ giúp em nhé.", "vi-VN", target_vi),
        ("Rora cảm ơn quý khách! Chúc quý khách kỳ nghỉ tuyệt vời.", "vi-VN", target_vi),
        ("Rora xin ghi nhận ý kiến để hoàn thiện hơn. Cảm ơn quý khách.", "vi-VN", target_vi),
        ("Dạ đây là toàn bộ cơ sở vật chất và tiện ích 5 sao của khách sạn ạ.", "vi-VN", target_vi),
        ("Xin lỗi quý khách, không thể kết nối tới AI Server.", "vi-VN", target_vi),
        ("Xác thực phòng thành công! Đơn phục vụ đã được tạo.", "vi-VN", target_vi),
        ("Quý khách có thể quét mã QR trên màn hình để lưu lại chỉ dẫn đường đi trên điện thoại nhé ạ.", "vi-VN", target_vi),
        ("You can scan the QR code on the screen to save directions on your mobile phone.", "en-US", target_en),
        ("Dạ em đã hiểu ạ.", "vi-VN", target_vi),
        ("I understand.", "en-US", target_en),
    ]
