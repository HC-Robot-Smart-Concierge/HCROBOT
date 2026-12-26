from typing import Dict, List


def get_room_pin_prompt(lang_code: str = "vi-VN") -> str:
    """Use the same guest PIN instruction for every service and response channel."""
    return "Please enter your PIN." if str(lang_code).lower().startswith("en") else "Vui lòng nhập mã PIN."


# Tập trung toàn bộ từ khóa phân loại ý định dịch vụ khách sạn (DRY Principle)
SERVICE_KEYWORDS: Dict[str, List[str]] = {
    # No bare "huy": the router also substring-matches, and "chuyển" contains "huy".
    "cancel_service": [
        "hủy", "hủy yêu cầu", "huy yeu cau", "hủy phòng", "huy phong",
        "hủy đơn", "huy don", "hủy món", "huy mon", "không cần nữa", "khong can nua",
        "thôi không cần", "thoi khong can", "không lấy nữa", "khong lay nua",
        "bỏ yêu cầu", "bo yeu cau", "cancel", "cancellation", "cancel request",
        "cancel order"
    ],
    "laundry": [
        "giặt", "giat", "giặt ủi", "giat ui", "giặt là", "giat la",
        "giặt sấy", "giat say", "ủi đồ", "ui do", "ủi quần áo", "giặt hấp",
        "laundry", "dry cleaning", "giặt áo", "giặt quần", "là quần áo"
    ],
    "wake_up": [
        "báo thức", "bao thuc", "gọi báo thức", "goi bao thuc", "đặt báo thức", "dat bao thuc",
        "cài báo thức", "cai bao thuc", "hẹn báo thức", "hen bao thuc",
        "gọi dậy", "goi day", "đánh thức", "danh thuc", "nhắc dậy", "nhac day",
        "wake up", "wake-up", "wakeup", "wake up call", "wake-up call", "wakeup call"
    ],
    "housekeeping": [
        # Bare "goi" can mean gọi/gỏi/gối and "nem" is also a dish.
        "khăn", "khan", "dọn phòng", "don phong", "gối", "cai goi", "goi nam", "chăn", "chan",
        "nệm", "tam nem", "nem giuong", "dọn dẹp", "dọn vệ sinh", "vệ sinh phòng", "làm vệ sinh",
        "pillow", "pillows", "blanket", "blankets", "towels", "iron", "shampoo", "toothbrush",
        "towel", "clean room", "cleaning", "bàn ủi", "máy sấy", "dao cạo", "kem đánh răng",
        "bàn chải", "dầu gội", "sữa tắm", "giấy vệ sinh", "nước suối trong phòng",
        "massage tại phòng", "mát xa tại phòng", "mat xa tai phong", "đặt massage", "gọi massage", "spa tại phòng",
        "muốn massage", "muon massage", "cần massage", "can massage", "massage phòng", "massage phong", "mát xa phòng", "mat xa phong"
    ],
    "room_service": [
        "cơm", "com", "nước", "nuoc", "muốn ăn", "muon an", "muốn uống", "muon uong", "đồ ăn", "do an",
        "trà", "tra", "cà phê", "ca phe", "pizza", "phở", "pho", "bánh", "banh",
        "mì", "mi", "mì xào", "mi xao", "hải sản", "hai san", "bún", "bun", "cháo", "chao", "súp", "sup",
        "món", "mon", "món ăn", "mon an", "đồ ăn thức uống",
        "food", "drink", "nước uống", "nuoc uong", "bữa sáng", "gọi món", "đặt món", "nước ngọt", "bia", "trái cây",
        "đặt đồ ăn", "dat do an", "gọi đồ ăn", "goi do an", "order món", "order đồ ăn", "mang lên", "giao lên", "đem lên",
        "đặt dịch vụ", "dat dich vu", "đặt thêm dịch vụ", "dat them dich vu",
        "dịch vụ lên phòng", "dich vu len phong", "dịch vụ phòng", "dich vu phong",
        "muốn đặt dịch vụ", "muon dat dich vu", "muốn đặt thêm", "muon dat them",
        "thêm dịch vụ", "them dich vu", "room service", "tiện ích phòng", "tien ich phong",
        "ly", "tách", "muỗng", "nĩa", "chén", "đĩa", "đá lạnh", "xô đá", "tableware", "ice"
    ],
    # Bare "túi"/"tui" were removed: "tui" is Southern for "tôi" ("tui muốn ăn cơm"),
    # and "mang đồ" also matched food ("mang đồ ăn lên phòng"). A bare "chuyển phòng"
    # (changing rooms) belongs to Reception; Bellman only moves the guest's belongings.
    "bellman": [
        "hành lý", "hanh ly", "hành lí", "hanh li", "vali", "túi xách", "xách túi", "chuyển đồ", "chuyen do",
        "xách đồ", "luggage", "bag", "bags", "baggage", "suitcase", "mang hành lý", "gửi hành lý", "giữ hành lý",
        "gửi giữ", "lấy lại hành lý", "chuyển hành lý", "khuân", "hỗ trợ hành lý", "ho tro hanh ly",
        "xách vali", "mang vali", "kéo vali", "bellman", "bellboy", "porter",
        "đồ thất lạc", "do that lac", "thất lạc", "that lac", "báo mất đồ", "bao mat do",
        "mất đồ", "mat do", "quên đồ", "quen do", "để quên đồ", "de quen do",
        "rơi đồ", "roi do", "tìm đồ", "tim do", "bỏ quên đồ", "bo quen do",
        "lost and found", "lost item", "missing item", "forgot item", "lost property"
    ],
    "maintenance": [
        "hư rồi", "hu roi", "bị hư", "bi hu", "hư hỏng", "hu hong", "hư đồ", "hu do", "đồ bị hư", "do bi hu",
        "phòng bị hư", "phong bi hu", "phòng tôi bị hư", "phong toi bi hu",
        "phòng bị hỏng", "phong bi hong", "phòng tôi bị hỏng", "phong toi bi hong",
        "báo hư", "bao hu", "hỏng", "hong", "bị hỏng", "bi hong", "sửa", "sua",
        "điều hòa", "dieu hoa", "bóng đèn", "bong den",
        "nước rò", "nuoc ro", "máy lạnh", "may lanh", "tủ lạnh", "tu lanh", "kẹt", "ket",
        "fix", "repair", "vòi sen", "vòi nước", "bồn cầu", "tắc", "mất điện", "mất wifi", "mat wifi",
        "mất mạng", "mat mang", "mất nước", "mat nuoc", "lost wifi", "lost power", "no wifi", "không lạnh", "cháy bóng",
        "báo hỏng", "báo sự cố", "bảo trì", "bao tri", "sửa chữa", "sua chua", "hỏng hóc", "hong hoc",
        "menu bảo trì", "menu sua chua", "báo sửa", "maintenance menu", "open maintenance", "repair menu",
        "broken", "not working", "chập điện", "hỏng điện", "không sáng", "bị nghẹt", "bị tắc"
    ],
    "restaurant": [
        "đặt bàn", "dat ban", "bàn ăn", "ban an", "nhà hàng", "table", "restaurant"
    ],
    "taxi": [
        "đặt taxi", "dat taxi", "gọi taxi", "goi taxi", "bắt taxi", "bat taxi",
        "xe taxi", "taxi", "đặt xe", "dat xe", "gọi xe", "goi xe",
        "sân bay", "cab", "ride", "xe đón", "xe dua don", "xe đưa đón", "grab", "book taxi"
    ],
    "concierge": [
        "concierge", "gặp người", "trợ giúp trực tiếp", "nhân viên hỗ trợ",
        "live call", "video call", "tổng đài", "gọi cho nhân viên",
        "gọi nhân viên", "gặp nhân viên", "kết nối nhân viên", "nói chuyện với nhân viên",
        "cho tôi gặp nhân viên", "gặp người thật", "nói chuyện với người thật", "kết nối người thật",
        "gọi tổng đài", "gọi hỗ trợ", "hỗ trợ viên", "gọi video",
        "gọi cho lễ tân", "gặp trực tiếp", "kết nối trực tiếp", "human support",
        "nhân viên tư vấn", "cho tôi gặp lễ tân", "gặp trực ban", "gọi trực ban", "gọi can thiệp",
        "call staff", "call human", "talk to human", "speak to human",
        "connect staff", "video call support", "talk to staff", "call receptionist",
        "human agent", "live agent", "talk to a person", "speak to a person", "live support"
    ],
        "query_order_status": [
        # Taxi & Vận chuyển (Taxi & Transport status query)
        "taxi tới chưa", "taxi toi chua", "taxi đến chưa", "taxi den chua", "xe tới chưa", "xe toi chua",
        "xe đến chưa", "xe den chua", "trạng thái taxi", "trang thai taxi", "kiểm tra taxi", "kiem tra taxi",
        "kiểm tra đặt taxi", "kiem tra dat taxi", "trạng thái đặt taxi", "trang thai dat taxi",
        "đã đặt taxi chưa", "da dat taxi chua", "xe taxi tới đâu rồi", "xe taxi toi dau roi",
        "taxi status", "check taxi", "cab status",
        # Xem lại món / đơn đã đặt (Review placed orders)
        "xem lại", "xem lai", "xem lại món", "xem lai mon", "xem lại đơn", "xem lai don", "xem lại đồ", "xem lai do",
        "cho tôi xem lại", "cho toi xem lai", "cho tôi xem lại món", "cho toi xem lai mon",
        "cho tôi xem lại đơn", "cho toi xem lai don", "cho tôi xem món", "cho toi xem mon",
        "cho tôi xem đơn", "cho toi xem don", "cho xem món", "cho xem don", "cho tôi xem", "cho toi xem", "cho xem",
        "xem món", "xem mon", "xem đơn", "xem don",
        "xem lại món đồ đặc", "xem lai mon do dac", "xem lại món đồ đạc", "xem lai mon do dac",
        "món đồ đặc", "mon do dac", "món đồ đạc", "mon do dac", "đồ đặc", "do dac", "đồ đạc",
        "món đã đặt", "mon da dat", "đơn đã đặt", "don da dat", "đồ đã đặt", "do da dat",
        "món nào đã đặt", "mon nao da dat", "những món đã đặt", "nhung mon da dat",
        "tôi đã đặt món gì", "toi da dat mon gi", "tôi đã gọi món gì", "toi da goi mon gi",
        "tôi đã đặt những gì", "toi da dat nhung gi", "tôi đã gọi những gì", "toi da goi nhung gi",
        "đã đặt món gì", "da dat mon gi", "đã gọi món gì", "da goi mon gi",
        "đã đặt những gì", "da dat nhung gi", "đã gọi những gì", "da goi nhung gi",
        "danh sách món đã đặt", "danh sach mon da dat", "danh sách đồ đã đặt", "danh sach do da dat",
        "danh sách món", "danh sach mon", "danh sách đơn", "danh sach don",
        "review my order", "review order", "show my order", "view my order", "what did i order",
        "check my order", "check order", "see my order", "see what i ordered",
        "trạng thái", "trang thai", "tình trạng", "tinh trang", "tiến độ", "tien do", "kiểm tra món", "kiem tra mon", "kiểm tra đơn", "kiem tra don",
        "đến đâu rồi", "den dau roi", "tới đâu rồi", "toi dau roi", "tới đâu", "toi dau", "đến đâu", "den dau",
        "thế nào rồi", "the nao roi", "sao rồi", "sao roi", "như thế nào rồi", "nhu the nao roi", "ra sao rồi", "ra sao roi",
        "xong chưa", "xong chua", "làm xong chưa", "lam xong chua", "nấu xong chưa", "nau xong chua", "chế biến",
        "làm tới đâu", "lam toi dau", "làm đến đâu", "lam den dau", "nấu tới đâu", "nau toi dau",
        "dọn phòng tới đâu", "don phong toi dau", "dọn phòng xong chưa", "don phong xong chua",
        "tiến độ dọn phòng", "tien do don phong", "trạng thái dọn phòng", "trang thai don phong",
        "dọn phòng đến đâu", "don phong den dau", "dọn dẹp tới đâu", "don dep toi dau", "dọn dẹp xong chưa",
        "khăn tắm mang lên chưa", "khan tam mang len chua", "tiến độ dịch vụ", "tien do dich vu",
        "tiến độ room service", "tien do room service", "room service tới đâu", "room service xong chưa",
        "tình trạng phục vụ phòng", "tinh trang phuc vu phong", "tình trạng dọn phòng", "tinh trang don phong",
        "housekeeping status", "room cleaning status",
        # Bảo trì & Kỹ thuật (Maintenance & Repair status query)
        "sửa chữa tới đâu", "sua chua toi dau", "bảo trì tới đâu", "bao tri toi dau",
        "sửa điều hòa tới đâu", "sua dieu hoa toi dau", "sửa máy lạnh tới đâu", "sua may lanh toi dau",
        "tiến độ sửa chữa", "tien do sua chua", "tiến độ bảo trì", "tien do bao tri",
        "sửa xong chưa", "sua xong chua", "bảo trì xong chưa", "bao tri xong chua",
        "kỹ thuật lên chưa", "ky thuat len chua", "thợ tới chưa", "tho toi chua", "thợ lên chưa", "tho len chua",
        "kỹ thuật viên tới chưa", "ky thuat vien toi chua", "tình trạng sửa chữa", "tinh trang sua chua",
        "tình trạng bảo trì", "tinh trang bao tri", "trạng thái bảo trì", "trang thai bao tri",
        "maintenance status", "repair status", "fix status", "is technician coming",
        "repair progress", "maintenance progress", "how is my repair", "how is the repair", "is it fixed", "repaired yet", "is the repair done",
        "giao chưa", "giao chua", "đang giao chưa", "đem lên chưa", "mang lên chưa",
        "tới phòng chưa", "toi phong chua", "đến phòng chưa", "den phong chua",
        "đã tới phòng chưa", "da toi phong chua", "đã đến phòng chưa", "da den phong chua",
        "lên phòng chưa", "len phong chua", "đã lên phòng chưa", "da len phong chua",
        "tới chưa", "toi chua", "đến chưa", "den chua", "đã tới chưa", "da toi chua",
        "đã đến chưa", "da den chua", "mang tới chưa", "mang toi chua",
        "giao tới chưa", "giao toi chua", "có chưa", "co chua", "đã có chưa", "da co chua",
        "mát xa tới chưa", "mat xa toi chua", "massage tới chưa", "massage toi chua",
        "nước uống tới chưa", "nuoc uong toi chua", "đồ ăn tới chưa", "do an toi chua",
        "khi nào có", "bao giờ có", "sắp có chưa", "chờ lâu", "đợi lâu",
        "kiểm tra đơn", "kiem tra don", "kiểm tra món", "kiem tra mon", "kiểm tra đồ ăn", "kiem tra do an",
        "tình trạng đơn", "tinh trang don", "tình trạng món", "tinh trang mon", "tình trạng dịch vụ", "tinh trang dich vu",
        "đơn hàng của tôi", "món ăn của tôi", "đồ ăn của tôi", "món tôi đặt", "đồ tôi đặt", "đơn tôi đặt",
        "tại sao từ chối", "tai sao tu choi", "sao từ chối", "sao tu choi", "sao lại từ chối", "sao lai tu choi",
        "vì sao từ chối", "vi sao tu choi", "tại sao bị từ chối", "tai sao bi tu choi", "sao bị từ chối", "sao bi tu choi",
        "vì sao bị từ chối", "vi sao bi tu choi", "lý do từ chối", "ly do tu choi", "lý do bị từ chối", "ly do bi tu choi",
        "lý do gì", "ly do gi", "sao món của tôi bị từ chối", "tại sao món của tôi bị từ chối", "sao đơn của tôi bị từ chối",
        "tại sao đơn của tôi bị từ chối", "sao không nhận đơn", "sao khong nhan don", "tại sao không nhận", "tai sao khong nhan",
        "tại sao bị hủy", "tai sao bi huy", "sao bị hủy", "sao bi huy", "lý do hủy", "ly do huy", "lý do bị hủy",
        "why was it rejected", "why was my order rejected", "reason for rejection", "why declined", "why rejected",
        "order status", "food status", "status of my order", "where is my order", "is my order ready",
        "check my order", "check order",
        # Bellman progress (English); phrased as questions so they never read as a new request.
        "arrived yet", "here yet", "up yet", "delivered yet", "brought up yet", "on its way",
        "on their way", "where is my luggage", "where are my bags", "where is my suitcase",
        "luggage status", "status of my luggage"
    ],
    "reception": [
        "lễ tân", "check out", "checkout", "check in", "checkin",
        "đổi phòng", "doi phong", "trả phòng", "tra phong", "front desk", "reception",
        "gia hạn phòng", "mất chìa khóa", "khóa phòng"
    ],
}

import re

# Menu trigger keyword sets (Single Source of Truth)
MAINTENANCE_MENU_TRIGGER_KEYWORDS: List[str] = sorted(list(set([
    "menu bảo trì", "menu bao tri", "menu sửa chữa", "menu sua chua",
    "danh mục bảo trì", "danh muc bao tri", "danh mục sửa chữa", "danh muc sua chua",
    "danh mục sự cố", "danh muc su co", "mở bảo trì", "mo bao tri",
    "báo hỏng", "bao hong", "báo sự cố", "bao su co",
    "báo hư", "bao hu",
    "hỏng hóc", "hong hoc", "kỹ thuật phòng", "ky thuat phong",
    "bị hư", "bi hu", "hư rồi", "hu roi", "hư hỏng", "hu hong", "hư đồ", "hu do", "đồ bị hư", "do bi hu",
    "phòng bị hư", "phong bi hu", "phòng tôi bị hư", "phong toi bi hu",
    "phòng bị hỏng", "phong bi hong", "phòng tôi bị hỏng", "phong toi bi hong",
    "bị hỏng", "bi hong",
    "maintenance menu", "repair menu", "open maintenance", "fix issue", "report issue"
])))

# Phrases that ask for the Bellman menu itself rather than one specific luggage task.
BELLMAN_MENU_TRIGGER_KEYWORDS: List[str] = [
    "menu hành lý", "menu hanh ly", "menu bellman", "dịch vụ hành lý", "dich vu hanh ly",
    "dịch vụ bellman", "hỗ trợ hành lý", "ho tro hanh ly", "danh mục hành lý",
    "luggage menu", "bellman menu", "luggage service", "luggage services", "luggage assistance",
    "luggage help", "bell service", "bell services",
]

LOST_FOUND_KEYWORDS: List[str] = [
    "thất lạc", "that lac", "mất đồ", "mat do",
    "mất hành lý", "mat hanh ly", "mất hành lí", "mat hanh li", "mất vali", "mat vali",
    "quên hành lý", "quen hanh ly", "quên vali", "quen vali", "tìm hành lý", "tim hanh ly", "tìm vali", "tim vali",
    "mất ví", "mat vi", "mất túi", "mat tui", "mất điện thoại", "mat dien thoai",
    "mất thẻ", "mat the", "mất chìa", "mat chia", "mất hộ chiếu", "mat ho chieu", "quên đồ", "quen do",
    "để quên", "de quen", "bỏ quên", "bo quen", "rơi đồ", "roi do",
    "làm rơi", "lam roi", "tìm đồ", "tim do",
    "lost luggage", "missing luggage", "lost suitcase", "lost bag", "missing bag",
    "lost and found", "lost item", "missing item", "lost property", "left behind",
]

for _lf_kw in LOST_FOUND_KEYWORDS:
    if _lf_kw not in SERVICE_KEYWORDS["bellman"]:
        SERVICE_KEYWORDS["bellman"].append(_lf_kw)


_NON_ITEM_LOST_RE = re.compile(
    r"\b(?:father|mother|mom|dad|parent|parents|son|daughter|child|children|kid|kids|baby|"
    r"wife|husband|partner|brother|sister|friend|family|grandma|grandpa|grandfather|grandmother|person|people|"
    r"dog|dogs|cat|cats|pet|pets|puppy|kitten|"
    r"wifi|wi[\s-]?fi|internet|network|signal|connection|power|electricity|water|hot\s+water|ac|aircon|air\s+conditioner|light|lights|tv|"
    r"password|pin|passcode|code|way|direction|directions|booking|reservation|appetite|sleep|mind|memory|temper|patience|control|track|hope|weight|job|match|game)\b"
    r"|(?:(?<!\w)(?:mất|mat|quên|quen|lạc|lac|không\s*thấy|khong\s*thay|chưa\s*thấy|chua\s*thay)\s+(?:wifi|wi[\s-]?fi|mạng|mang|điện|dien|nước|nuoc|tín\s*hiệu|tin\s*hieu|kết\s*nối|ket\s*noi|sóng|song|mật\s*khẩu|mat\s*khau|mã\s*pin|ma\s*pin|đường|duong|bố|bo|ba|mẹ|me|má|ma|cha|con|vợ|vo|chồng|chong|bạn|ban|người\s*thân|nguoi\s*than|ông|ong|bà|ba|chó|cho|mèo|meo|thú\s*cưng|thu\s*cung)(?!\w))"
    r"|(?:lạc\s*(?:đường|duong|mất|mat|con|người|nguoi|chó|cho|mèo|meo|thú\s*cưng|thu\s*cung))",
    re.IGNORECASE,
)
_EN_LOST_ITEM_NOUNS = (
    r"(?:luggage|suitcase|suitcases|bag|bags|baggage|backpack|purse|handbag|wallet|phone|mobile|cellphone|"
    r"passport|id\s*card|credit\s*card|room\s*card|keycard|key|keys|watch|ring|jewelry|jewellery|laptop|tablet|ipad|"
    r"charger|glasses|sunglasses|umbrella|jacket|coat|hat|shoes|camera|headphones|earbuds|airpods|"
    r"item|items|belongings?|stuff|property|package|parcel|box)"
)
_VI_LOST_ITEM_NOUNS = (
    r"(?:vali|hành\s*l[ýíy]|hanh\s*l[yi]|túi(?:\s*xách)?|tui(?:\s*xach)?|ba\s*lô|balo|ví|vi(?:\s*tiền|\s*tien|\s*da)?|"
    r"điện\s*thoại|dien\s*thoai|hộ\s*chiếu|ho\s*chieu|giấy\s*tờ|giay\s*to|cccd|cmnd|chìa\s*khóa|chia\s*khoa|"
    r"thẻ(?:\s*từ|\s*phòng|\s*ngân\s*hàng)?|the\s*(?:tu|phong|ngan\s*hang|tin\s*dung)|"
    r"đồng\s*hồ|dong\s*ho|nhẫn|nhan|trang\s*sức|trang\s*suc|kính|kinh|máy\s*tính|may\s*tinh|laptop|"
    r"sạc|sac|tai\s*nghe|áo\s*khoác|ao\s*khoac|máy\s*ảnh|may\s*anh|đồ\s*đạc|do\s*dac|đồ\s*cá\s*nhân|do\s*ca\s*nhan|đồ)"
)
_LOST_ITEM_COMBO_RE = re.compile(
    rf"(?:\b(?:lost|missing|forgot(?:ten)?|misplaced|dropped|left|can'?t\s+find|cannot\s+find|haven'?t\s+found|didn'?t\s+find)\b(?:\s+\w+){{0,4}}\s+{_EN_LOST_ITEM_NOUNS}\b)"
    rf"|(?:(?:mất|mat|quên|quen|để\s*quên|de\s*quen|bỏ\s*quên|bo\s*quen|làm\s*rơi|lam\s*roi|đánh\s*rơi|danh\s*roi|rơi|roi|chưa\s*tìm\s*thấy|chua\s*tim\s*thay|không\s*tìm\s*thấy|khong\s*tim\s*thay|tìm|tim)\s+(?:\w+\s+){{0,3}}{_VI_LOST_ITEM_NOUNS}(?!\w))",
    re.IGNORECASE,
)

_FOUND_ITEM_NEGATION_RE = re.compile(
    r"(?:chưa|chua|không|khong|ko)\s+(?:tìm|tim)\s*thấy"
    r"|\b(?:haven'?t|hasn'?t|didn'?t|don'?t|can'?t|cannot|not)\s+(?:found|find)\b",
    re.IGNORECASE,
)
_FOUND_ITEM_RETURN_RE = re.compile(
    r"(?:nhặt\s*được|nhat\s*duoc|lượm\s*được|luom\s*duoc|nhặt\s*thấy|nhat\s*thay)"
    r"|(?:(?:tôi|toi|mình|minh|em|anh|chị|chi)\s+(?:vừa\s+|mới\s+)?(?:nhặt|nhat|lượm|luom|tìm\s*thấy|tim\s*thay|thấy|thay)\b.*(?:đồ|do|ví|vi|túi|tui|vali|hành\s*l[ýíy]|hanh\s*l[yi]|điện\s*thoại|dien\s*thoai|hộ\s*chiếu|ho\s*chieu|chìa\s*khóa|chia\s*khoa|thẻ|the|đồng\s*hồ|dong\s*ho|máy\s*ảnh|may\s*anh|của\s*ai|cua\s*ai|bỏ\s*quên|bo\s*quen|để\s*quên|de\s*quen|thất\s*lạc|that\s*lac|rơi|roi))"
    r"|(?:(?:trả|tra|gửi|gui|nộp|nop|bàn\s*giao|ban\s*giao|đưa|dua)\s+(?:lại\s+)?(?:đồ|do|ví|vi|túi|tui|vali|hành\s*l[ýíy]|hanh\s*l[yi]|điện\s*thoại|dien\s*thoai|hộ\s*chiếu|ho\s*chieu).*(?:nhặt|nhat|lượm|luom|ai\s*bỏ\s*quên|ai\s*bo\s*quen|ai\s*để\s*quên|ai\s*de\s*quen|của\s*người\s*khác|cua\s*nguoi\s*khac|của\s*ai|cua\s*ai|thất\s*lạc|that\s*lac))"
    r"|(?:(?:có\s*ai|co\s*ai|ai\s*đó|ai\s*do)\s+(?:đánh\s*rơi|danh\s*roi|làm\s*rơi|lam\s*roi|bỏ\s*quên|bo\s*quen|để\s*quên|de\s*quen|quên|quen))"
    r"|(?:\b(?:i|we)\s+(?:just\s+)?found\b.*\b(?:wallet|phone|bag|bags|suitcase|luggage|baggage|passport|id|card|key|keys|keycard|watch|ring|laptop|item|items|something|belongings?|stuff|property|this)\b)"
    r"|(?:\bfound\s+(?:a|an|some|someone'?s|somebody'?s|another\s+guest'?s|this)\s+(?:lost\s+|missing\s+)?(?:wallet|phone|bag|bags|suitcase|luggage|baggage|passport|id|card|key|keys|keycard|watch|ring|laptop|item|items|belongings?|stuff|property)\b)"
    r"|(?:\b(?:return|turn\s+in|hand\s+in|drop\s+off|report)\s+(?:a\s+|some(?:one'?s)?\s+|this\s+)?(?:found|unattended|left[\s-]?behind)\s+(?:item|items|bag|luggage|suitcase|wallet|phone|passport|property|stuff|belongings?)\b)"
    r"|(?:\b(?:return|turn\s+in|hand\s+in)\b.*\b(?:found|someone\s+left|left\s+behind|lost\s+(?:item|wallet|phone|bag|luggage|suitcase|passport|property|stuff))\b)"
    r"|(?:\bsomeone\s+(?:left|dropped|forgot|lost)\b)"
    r"|(?:\bwhere\s+(?:do\s+i|can\s+i|should\s+i|to)\s+(?:return|turn\s+in|hand\s+in|drop\s+off)\b.*\b(?:found|lost|missing|left\s+behind)\b)",
    re.IGNORECASE,
)


def is_found_item_text(text: str) -> bool:
    """Return True when a guest found someone else's lost item and wants to return/report it."""
    raw = (text or "").strip()
    if not raw or _FOUND_ITEM_NEGATION_RE.search(raw):
        return False
    return bool(_FOUND_ITEM_RETURN_RE.search(raw))


def is_lost_found_text(text: str) -> bool:
    """Return True only when the text describes a physical lost item/luggage report (never people, utilities, Wi-Fi, PINs, or directions)."""
    raw = (text or "").strip()
    if not raw or is_found_item_text(raw):
        return False
    lower = raw.lower()
    if _NON_ITEM_LOST_RE.search(lower) and not _LOST_ITEM_COMBO_RE.search(lower):
        return False
    return any(k in lower for k in LOST_FOUND_KEYWORDS) or bool(_LOST_ITEM_COMBO_RE.search(lower))

ROOM_SERVICE_MENU_TRIGGER_KEYWORDS: List[str] = sorted(list(set(
    SERVICE_KEYWORDS["housekeeping"] + [
        "dịch vụ phòng", "dich vu phong", "room service", "tiện ích phòng", "tien ich phong",
        "menu dịch vụ", "menu dich vu", "open room service"
    ]
)))

FOOD_MENU_TRIGGER_KEYWORDS: List[str] = sorted(list(set(
    SERVICE_KEYWORDS["room_service"] + [
        "menu đồ ăn", "thực đơn", "menu món ăn", "food menu", "đặt món", "gọi món", "order món", "open food menu",
        "order food", "can i order food", "i want to order food", "i'd like to order food", "order a meal",
        "order meals", "order dishes", "dining menu", "restaurant menu", "in-room dining", "in room dining",
        "room service food", "room service menu", "show food menu", "show me the menu", "view menu", "open menu",
        "cho tôi đặt món", "cho tôi xem thực đơn", "cho tôi xem menu", "mở thực đơn", "mở menu", "đặt đồ ăn", "gọi đồ ăn"
    ]
)))


# Compile the complete service vocabulary once. Per-word re.search calls
# otherwise evict each other's compiled patterns on every guest turn.
_SERVICE_WORDS = re.compile(
    r"\b(?:" + "|".join(
        re.escape(word) for action, words in SERVICE_KEYWORDS.items()
        if action not in ("chitchat", "faq") for word in words if word
    ) + r")\b"
)


def has_service_keyword(lower_text: str) -> bool:
    return bool(_SERVICE_WORDS.search(lower_text))


def contains_keyword(text: str, keywords: List[str]) -> bool:
    """Match whole words, including longer tokens like 'hong' that occur in 'phong'."""
    return any(re.search(rf"(?<!\w){re.escape(k)}(?!\w)", text) for k in keywords if k and k in text)


def build_keyword_regex(keywords: List[str]) -> re.Pattern:
    """Build a fast, case-insensitive, boundary-aware regex from a list of keywords."""
    escaped = [re.escape(k) for k in sorted(keywords, key=len, reverse=True) if k]
    return re.compile(rf"(?<!\w)({'|'.join(escaped)})(?!\w)", re.IGNORECASE)


MAINTENANCE_REGEX: re.Pattern = build_keyword_regex(SERVICE_KEYWORDS["maintenance"])
HOUSEKEEPING_REGEX: re.Pattern = build_keyword_regex(SERVICE_KEYWORDS["housekeeping"])
ROOM_SERVICE_FOOD_REGEX: re.Pattern = build_keyword_regex(SERVICE_KEYWORDS["room_service"])
STATUS_QUERY_REGEX: re.Pattern = build_keyword_regex(SERVICE_KEYWORDS["query_order_status"])
TAXI_REGEX: re.Pattern = build_keyword_regex(SERVICE_KEYWORDS["taxi"])
CANCEL_SERVICE_REGEX: re.Pattern = build_keyword_regex(SERVICE_KEYWORDS["cancel_service"])

PILLOW_REQUEST = re.compile(r"\b(?:\d+|mot|hai|ba|bon|them|chiec|cai) goi(?=[.,!?]|\s*(?:$|phong\b|cho\b|nua\b|nam\b|a\b))")
CORRESPONDING_ORDER = {"dining": "food_order", "room-service": "amenity_order"}


def voice_order_action(action: str, items: str, catalog_match=None) -> str:
    """Only general, non-catalog service requests still need intent-based routing."""
    if catalog_match and catalog_match.get("lines"):
        return CORRESPONDING_ORDER[catalog_match["catalog"]]
    if action in {"housekeeping", "laundry"}:
        return "amenity_order"
    if action == "restaurant":
        return "food_order"
    if action != "room_service":
        return action
    text = (items or "").casefold()
    if HOUSEKEEPING_REGEX.search(text) or PILLOW_REQUEST.search(text):
        return "amenity_order"
    return "food_order"


# Compiled exclusion regex for wayfinding / map routing to NEVER intercept orders or maintenance requests
ORDER_OR_SERVICE_EXCLUSION_KEYWORDS: List[str] = sorted(list(set(
    SERVICE_KEYWORDS["maintenance"] +
    SERVICE_KEYWORDS["housekeeping"] +
    SERVICE_KEYWORDS["room_service"] +
    SERVICE_KEYWORDS["laundry"] +
    SERVICE_KEYWORDS["cancel_service"] +
    [
        "đặt", "dat", "order", "gọi món", "goi mon", "gọi", "goi", "mang", "giao",
        "lấy", "lay", "đem", "gửi", "thêm", "mượn", "cần", "can", "muốn", "xin",
        "cho tôi", "cho mình", "cho em", "yêu cầu", "sự cố", "broken", "repair", "fix"
    ]
)))

ORDER_OR_SERVICE_EXCLUSION_REGEX: re.Pattern = build_keyword_regex(ORDER_OR_SERVICE_EXCLUSION_KEYWORDS)

