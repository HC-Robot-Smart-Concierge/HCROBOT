"""Shared service prompts for live replies and background audio generation."""

from .constants import get_room_pin_prompt


# English, Vietnamese. Insert the room only when the live request supplies one.
_PROMPTS = {
    "food_menu": (
        "Certainly! I have opened our In-Room Dining Menu on screen{room}. Please browse and choose your favorite dishes and drinks!",
        "Dạ em đã mở Thực đơn chọn món trên màn hình{room} rồi ạ. Quý khách chạm chọn món ăn và đồ uống yêu thích nhé ạ!",
    ),
    "room_service": (
        "Certainly! I have opened our Room Service menu on screen{room}. Please browse and choose your favorite items!",
        "Dạ em đã mở danh mục Dịch vụ phòng trên màn hình{room} rồi ạ. Quý khách chạm chọn khăn tắm, massage spa hoặc giặt ủi nhé ạ!",
    ),
    "maintenance": (
        "Certainly! I have opened our Maintenance & Repair menu on screen{room}. Please select the issue you are experiencing or track your repair progress!",
        "Dạ em đã mở danh mục Báo hỏng & Sửa chữa trên màn hình{room} rồi ạ. Quý khách chạm chọn sự cố hoặc tra cứu tiến độ nhé ạ!",
    ),
    "bellman": (
        "I have opened the Luggage & Bell Services menu{room}. Please choose the service you need.",
        "Dạ em đã mở danh mục Hỗ trợ Hành lý{room} trên màn hình. Quý khách chạm chọn dịch vụ cần hỗ trợ nhé ạ!",
    ),
    "wake_up": (
        "What time would you like me to schedule your wake-up call?",
        "Dạ quý khách muốn đặt báo thức lúc mấy giờ ạ?",
    ),
    "maintenance_choose": (
        "I have opened the Maintenance & Repair menu on screen for you. Please select the issue you are experiencing and enter your room number!",
        "Dạ em đã mở danh mục Báo hỏng & Sửa chữa trên màn hình rồi ạ. Quý khách vui lòng chạm chọn sự cố và nhập số phòng của mình nhé ạ!",
    ),
    "services_overview": (
        "Here is our in-room service menu. You can tap items or speak directly to order towels, housekeeping, laundry, or spa!",
        "Dạ đây là menu dịch vụ phòng. Quý khách có thể chọn trực tiếp hoặc nói với em món dịch vụ cần phục vụ nhé ạ!",
    ),
    "select_room": (
        "Please select your room number on the screen.",
        "Quý khách vui lòng chọn số phòng lưu trú trên màn hình ạ.",
    ),
}

_SUBJECTS = {
    "room_service": ("room service and dining", "đồ ăn, thức uống và phục vụ phòng"),
    "housekeeping": ("housekeeping services", "dọn phòng và tiện ích buồng phòng"),
    "bellman": ("luggage assistance", "dịch vụ hành lý"),
    "maintenance": ("maintenance support", "bộ phận kỹ thuật sửa chữa"),
    "restaurant": ("restaurant reservation", "đặt bàn nhà hàng"),
    "taxi": ("taxi booking", "đặt xe taxi và di chuyển"),
    "reception": ("front desk services", "dịch vụ lễ tân tiền sảnh"),
    "laundry": ("laundry and dry cleaning services", "dịch vụ giặt ủi buồng phòng"),
    "wake_up": ("wake-up call scheduling", "đặt lịch báo thức"),
    "cancel_service": ("cancelling your request", "hủy yêu cầu dịch vụ"),
    "lost_found": ("lost and found item report", "báo cáo và tìm kiếm đồ thất lạc"),
}


def service_prompt(key: str, language: str, room_number=None) -> str:
    english = language == "en-US"
    room = ""
    if room_number:
        room = f" for Room {room_number}" if english else f" cho Phòng {room_number}"
    return _PROMPTS[key][0 if english else 1].format(room=room)


def room_number_prompt(action: str, language: str) -> str:
    en, vi = _SUBJECTS.get(action, ("this service", "dịch vụ"))
    if language == "en-US":
        return f"Certainly! I would be glad to help you with {en}. Could you please let me know your room number?"
    return f"Dạ em sẽ hỗ trợ {vi} cho quý khách ngay ạ! Quý khách vui lòng cho em xin số phòng của mình là bao nhiêu ạ?"


def service_speech():
    languages = ("vi-VN", "en-US")
    for language in languages:
        yield get_room_pin_prompt(language), language
    for key in _PROMPTS:
        for language in languages:
            yield service_prompt(key, language), language
    for action in _SUBJECTS:
        if action != "maintenance":  # This flow opens its own room picker.
            for language in languages:
                yield room_number_prompt(action, language), language
