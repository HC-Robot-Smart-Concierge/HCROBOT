"""Resolve explicit guest requests against the departments' committed catalogs."""
import logging
import re

from sqlalchemy import Float, String, literal, select, union_all
from sqlalchemy.exc import SQLAlchemyError

from app.models.guest_service_option import GuestServiceOption as Option
from app.models.maintenance import MaintenanceCatalogItem as Repair
from app.models.menu import FoodItem, Menu, MenuItem
from app.models.room_service import RoomServiceCatalogItem as Service
from app.services.maintenance_request_service import is_fault_report, normalize_text
from app.services.published_catalog import dining_available, live_catalog_entries


# One snapshot per request. Include unavailable rows so they cannot fall through to a free-text order.
def catalog_statement():
    empty = literal(None, String)
    return union_all(
        select(literal("dining").label("catalog"), MenuItem.id, FoodItem.name, empty.label("name_en"),
               MenuItem.price, MenuItem.food_item_id, Menu.name.label("menu"), empty.label("code"),
               dining_available().label("active")).select_from(MenuItem).join(MenuItem.menu).join(MenuItem.food_item),
        select(literal("room-service"), Service.id, Service.name, empty, Service.price, empty, empty, empty,
               Service.is_available & live_catalog_entries("room-service", Service)),
        select(literal("maintenance"), Repair.id, Repair.name_vi, Repair.name_en, literal(None, Float),
               empty, empty, empty, Repair.is_active & live_catalog_entries("maintenance", Repair)),
        select(Option.catalog, Option.id, Option.name_vi, Option.name_en, literal(None, Float),
               empty, empty, Option.code, Option.is_active).where(Option.catalog.in_(("bell", "reception", "taxi"))),
    )


_ACTIONS = {"dining": "room_service", "room-service": "housekeeping", "maintenance": "maintenance",
            "bell": "bellman", "taxi": "taxi", "reception": "reception"}
_REQUEST = re.compile(r"\b(cho|xin|muon|can|dat|goi|mang|lay|them|gui|yeu cau|bao hong|sua|"
                      r"book|order|bring|please|want|need|would like|can i get|send|fix)\b")
_INQUIRY = re.compile(r"\b(bao nhieu|o dau|may gio|khi nao|gia|xem|chi duong|trang thai|tien do|"
                      r"cho (?:toi )?hoi|co .+ khong|da dat|da goi|huy|where|how much|price|status|when|cancel|show me)\b")
# A complete menu command has no item to resolve. Never use a substring
# match here: additional words may identify a product or a prior offer.
_BROWSE_ONLY = re.compile(
    r"(?:(?:cho toi|toi muon|toi can|vui long) )?"
    r"(?:(?:goi|dat) (?:mon(?: an)?|do an|dich vu(?: phong)?)|"
    r"(?:mo )?(?:thuc don|menu(?: do an| mon an| dich vu phong| sua chua| bao hong| hanh ly)?|dich vu phong))"
    r"|(?:(?:can i|i want to|i would like to|please) )?"
    r"(?:order (?:food|a meal)|open (?:the )?(?:(?:food|room service|maintenance|luggage) )?menu)"
)
_NEGATIVE = re.compile(r"\b(khong (?:muon|can|lay|goi|dat)|dung (?:goi|dat|mang)|do not|don t|no longer)\b")
_NUMBERS = {"mot": 1, "hai": 2, "ba": 3, "bon": 4, "nam": 5, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5}
_QTY = re.compile(r"\b([1-9]\d?|" + "|".join(_NUMBERS) + r")(?: (?:to|bat|ly|cai|phan|suat|dia|bo|chai|chiec|cups? of|bowls? of))?$")


def _quantity(before):
    match = _QTY.search(before)
    if not match or before[:match.start()].endswith(("phong ", "room ")):
        return 1
    word = match[1]
    return int(word) if word.isdigit() else _NUMBERS[word]


def _clarify(reason, choices=None):
    return {"action": "clarify_catalog", "reason": reason, "choices": choices or []}


def _label(row):
    price = row["price"]
    return f"{row['name']} ({row['menu']}, {price:,.0f} đ)" if row["menu"] else row["name"]


def match_catalog(text, rows, *, choosing=False):
    """Use the longest whole phrase. Never pick the first department/price on a tie."""
    words = text.split()
    matches = {}
    for row in rows:
        for label in (row["name"], row["name_en"]):
            tokens = normalize_text(label).split()
            if not tokens or tokens[0] not in words:
                continue
            for start, word in enumerate(words):
                if word != tokens[0]:
                    continue
                length = 0
                while length < len(tokens) and start + length < len(words) and words[start + length] == tokens[length]:
                    length += 1
                exact = length == len(tokens)
                if not exact and (length < 2 or row["catalog"] not in ("dining", "room-service")):
                    continue
                matches.setdefault((start, length, exact), {})[row["catalog"], row["id"]] = row
    if not matches:
        return None
    end, spans = 0, []
    for start, length, exact in sorted(matches, key=lambda key: (key[0], -key[1], not key[2])):
        if start < end:
            continue
        end = start + length
        spans.append((start, length, exact))
    # A word inside a name ("sữa" in a beverage, for example) is not a request verb.
    outside = words[:]
    for start, length, _ in spans:
        outside[start:start + length] = [""] * length
    if not choosing and not _REQUEST.search(" ".join(outside)):
        return None
    if any(word in ("va", "and") for word in outside[:spans[0][0]] + outside[end:]):
        return _clarify("separate")
    selected = []
    for start, length, exact in spans:
        qty = _quantity(" ".join(words[:start]))
        options = [row for row in matches[start, length, exact].values() if row["active"]]
        if not options:
            return _clarify("unavailable")
        if len(options) > 1:
            named = [row for row in options if row["menu"] and f" {normalize_text(row['menu'])} " in f" {text} "]
            if named and all(row["catalog"] == "dining" for row in options):
                options = named
        if len({row["catalog"] for row in options}) > 1:
            return _clarify("departments")
        if len(options) > 1 or not exact:
            if len(spans) > 1:
                return _clarify("separate")
            choices = sorted(options, key=_label)[:4]
            return {**_clarify("choose", [_label(row) for row in choices]), "qty": qty,
                    "offers": [[row["catalog"], row["id"], row["price"], normalize_text(row["name"]),
                                normalize_text(row["menu"] or "")]
                               for row in choices]}
        selected.append((options[0], qty))
    row = selected[0][0]
    catalog = row["catalog"]
    if any(item["catalog"] != catalog for item, _ in selected):
        return _clarify("departments")
    result = {"catalog": catalog, "action": _ACTIONS[catalog]}
    if catalog in ("dining", "room-service"):
        result["lines"] = []
        for item, qty in selected:
            line = {"name": item["name"], "price": item["price"], "qty": qty}
            if catalog == "dining":
                line.update(menu_item_id=item["id"], food_item_id=item["food_item_id"])
            else:
                line["room_service_item_id"] = item["id"]
            result["lines"].append(line)
    elif len(selected) > 1:
        return _clarify("departments")
    else:
        result.update(id=row["id"], code=row["code"])
        if catalog == "reception" and row["code"] == "wake_up":
            result["action"] = "wake_up"
    return result


def _offer_matches_followup(offer, text):
    name = offer[3]
    menu = offer[4] if len(offer) > 4 else ""
    if text == name:
        return True
    if menu and (text == f"{name} {menu}" or (f" {name} " in f" {text} " and f" {menu} " in f" {text} ")):
        return True
    return False


async def resolve_catalog_request(db, prompt, *, previous_choice=None):
    text = normalize_text(prompt)
    choosing = bool(previous_choice and any(_offer_matches_followup(offer, text) for offer in previous_choice["offers"]))
    if text in ("xin chao", "xin chao rora") or (not choosing and not _REQUEST.search(text)):
        return None
    if not choosing and (_BROWSE_ONLY.fullmatch(text) or _INQUIRY.search(text)):
        return None
    if _NEGATIVE.search(text) or re.search(r"\b(di ung|allergic|allergy)\b", text):
        return _clarify("negative")
    try:
        rows = (await db.execute(catalog_statement())).mappings().all()
    except (SQLAlchemyError, TimeoutError):
        await db.rollback()
        logging.getLogger(__name__).exception("Unable to read the guest catalog")
        return _clarify("offline")
    if is_fault_report(prompt):
        rows = [row for row in rows if row["catalog"] == "maintenance"]
    if choosing:
        # A bare follow-up may only select a previously offered item at the same price.
        matched_offers = [offer for offer in previous_choice["offers"] if _offer_matches_followup(offer, text)]
        allowed_keys = {(offer[0], offer[1], offer[2]) for offer in matched_offers}
        current_rows = [
            row for row in rows
            if row["active"] and (row["catalog"], row["id"], row["price"]) in allowed_keys
        ]
        if not current_rows or len(current_rows) != len(matched_offers):
            return _clarify("unavailable")
        return match_catalog(f"{previous_choice['qty']} {text}", rows, choosing=True) or _clarify("unavailable")
    return match_catalog(text, rows)


def clarification_reply(match, english):
    reason = match["reason"]
    if reason == "unavailable":
        return ("That option is currently unavailable. Please choose another." if english else
                "Mục này hiện ngừng phục vụ. Quý khách vui lòng chọn mục khác ạ.")
    if reason == "negative":
        return "No request was sent." if english else "Dạ em chưa gửi yêu cầu nào ạ."
    if reason == "offline":
        return ("I couldn't load the menu. No request was sent. Please try again." if english else
                "Em chưa tải được danh mục nên chưa gửi yêu cầu. Quý khách vui lòng thử lại ạ.")
    if reason == "separate":
        return ("Please make one request at a time. No request was sent." if english else
                "Em chưa ghi nhận đủ các mục nên chưa gửi đơn. Quý khách vui lòng nói riêng từng yêu cầu ạ.")
    if reason == "choose":
        choices = ", ".join(match["choices"])
        return (f"I found {choices}. Please say 'order' with the full name and menu, or select it on screen." if english else
                f"Em tìm thấy {choices}. Quý khách vui lòng nói “cho tôi” kèm tên đầy đủ và thực đơn, hoặc chọn trên màn hình ạ.")
    return ("Please select the service in its department's menu. I haven't sent any requests." if english else
            "Yêu cầu liên quan đến nhiều bộ phận. Quý khách vui lòng chọn riêng trong menu từng bộ phận. Em chưa gửi yêu cầu nào ạ.")
