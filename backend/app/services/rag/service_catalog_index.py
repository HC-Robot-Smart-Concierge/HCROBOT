"""Project the published hotel service catalog into the concierge knowledge index."""

from app.services.cache.knowledge_revision import invalidate_knowledge_answers
from app.services.rag.chroma import get_concierge_collection


SOURCE = "service_catalog"

_TITLES = {
    "types": ("Loại dịch vụ khách sạn", "Hotel service type"),
    "maintenance": ("Yêu cầu kỹ thuật và bảo trì", "Maintenance and repair"),
    "room-service": ("Dịch vụ phòng", "Room service"),
    "dishes": ("Món ăn và đồ uống", "Food and drinks"),
    "menus": ("Thực đơn", "Menu"),
    "menu-items": ("Món trong thực đơn", "Menu item"),
    "bell": ("Dịch vụ hành lý", "Bell services"),
    "reception": ("Dịch vụ lễ tân", "Front desk services"),
    "taxi": ("Hãng taxi", "Taxi company"),
}

_LABELS = {
    "code": ("Mã dịch vụ", "Service code"),
    "department": ("Bộ phận", "Department"),
    "menu_name": ("Thực đơn", "Menu"),
    "category": ("Phân loại", "Category"),
    "priority": ("Mức ưu tiên", "Priority"),
    "price": ("Giá", "Price"),
    "unit": ("Đơn vị tính", "Unit"),
    "prep_time": ("Thời gian chuẩn bị (phút)", "Preparation time (minutes)"),
    "prep_time_minutes": ("Thời gian chuẩn bị (phút)", "Preparation time (minutes)"),
    "estimated_fix_time": ("Thời gian xử lý dự kiến (phút)", "Estimated repair time (minutes)"),
    "hotline": ("Số điện thoại", "Phone number"),
    "short_code": ("Số rút gọn", "Short code"),
}


def build_service_knowledge(catalogs):
    """Index live records with a stable identity and a section for each conversation language."""
    active_menus = {row["id"] for row in catalogs["menus"]["rows"] if row["is_active"]}
    available_dishes = {row["id"]: row for row in catalogs["dishes"]["rows"] if row["is_available"]}
    entries = {}
    for catalog, labels in _TITLES.items():
        for row in catalogs[catalog]["rows"]:
            if not row.get("is_active", row.get("is_available", True)):
                continue
            dish = None
            if catalog == "menu-items":
                dish = available_dishes.get(row["food_item_id"])
                if not dish or row["menu_id"] not in active_menus:
                    continue
            for index, lang in enumerate(("vi", "en")):
                name = row.get(f"name_{lang}") or (dish or row).get("name") or row.get("name")
                if not name:
                    continue
                description = row.get(f"description_{lang}") or (dish or row).get("description") or row.get("description")
                text = [f"{labels[index]} · {name}", description]
                for field, field_labels in _LABELS.items():
                    value = row.get(field)
                    if value is None or value == "":
                        continue
                    if field == "price":
                        amount = str(value).removesuffix(".0")
                        value = f"{amount} {row.get('currency') or 'VND'}"
                    text.append(f"{field_labels[index]}: {value}")
                entries[f"service_catalog:{catalog}:{row['id']}:{lang}"] = (
                    "\n".join(line for line in text if line),
                    {"source": SOURCE, "category": "services", "language": lang, "section": name},
                )
    return entries


def sync_service_knowledge(catalogs):
    """Update changed records and remove entries that are no longer offered."""
    invalidate_knowledge_answers()
    try:
        entries = build_service_knowledge(catalogs)
        collection = get_concierge_collection()
        current = collection.get(where={"source": SOURCE}, include=["documents", "metadatas"])
        indexed = dict(zip(current["ids"], zip(current["documents"], current["metadatas"])))
        changed = [key for key, value in entries.items() if indexed.get(key) != value]
        stale = list(indexed.keys() - entries.keys())
        # Keep batches well below ChromaDB's per-request limit for large menus.
        for start in range(0, len(changed), 256):
            batch = changed[start:start + 256]
            collection.upsert(
                ids=batch,
                documents=[entries[key][0] for key in batch],
                metadatas=[entries[key][1] for key in batch],
            )
        for start in range(0, len(stale), 256):
            collection.delete(ids=stale[start:start + 256])
    finally:
        invalidate_knowledge_answers()
