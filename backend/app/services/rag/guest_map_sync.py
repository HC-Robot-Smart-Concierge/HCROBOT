"""Đồng bộ Sơ đồ tầng & Chỉ đường QR (Admin > Floor Maps & QR Wayfinding) vào Knowledge Vault.

Ghi một mục có đánh dấu vào 2 file md chính (vi + en) để RAG / LLM / menu Tiện ích
cùng đọc một nguồn với bản đồ kiosk và trang QR. Khôi phục mặc định => gỡ mục này.
"""

import logging
import os
import re
from typing import Any, Dict, List, Optional

from app.core.config import settings
from app.services.guest_map_routes import effective_steps

logger = logging.getLogger(__name__)

START_MARKER = "<!-- GUEST_MAP_SYNC_START -->"
END_MARKER = "<!-- GUEST_MAP_SYNC_END -->"
VAULT_FILES = {
    "vi": "hotel_facilities_floor_layout_vi.md",
    "en": "hotel_facilities_floor_layout_rag.md",
}
# File riêng của bản cũ: nay gộp vào 2 file chính, xoá để RAG không giữ 2 nguồn lệch nhau
LEGACY_FILE = "custom_floor_wayfinding.md"

_BLOCK_RE = re.compile(
    rf"\n*(?:---\s*\n+)?{re.escape(START_MARKER)}.*?{re.escape(END_MARKER)}\n?",
    re.DOTALL,
)


def _vault_dir(vault_dir: Optional[str] = None) -> str:
    return vault_dir or getattr(settings, "resolved_obsidian_vault_dir", settings.OBSIDIAN_VAULT_DIR)


def _get(obj: Any, key: str, default: Any = None) -> Any:
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def build_guest_map_markdown(config: Any, lang: str = "vi") -> str:
    """Mục md liệt kê tầng + điểm đến Admin cấu hình (không dùng `- **...**` để menu Tiện ích không đọc nhầm thành mô tả)."""
    is_en = lang == "en"
    floors = sorted(_get(config, "floors", []) or [], key=lambda f: _get(f, "floor_number", 0) or 0)
    dests = _get(config, "destinations", []) or []
    floor_by_id = {_get(f, "id"): f for f in floors}
    ground = next((f for f in floors if _get(f, "is_ground")), floors[0] if floors else None)

    if is_en:
        lines = [
            "## 14. Guest Wayfinding Floor Map & Destinations (Synced from Admin Floor Maps & QR)",
            "",
            "> This section mirrors the map shown on the robot screen and the QR page. "
            "When it differs from the sections above, THIS section is the latest and takes priority for locations and directions.",
            "",
            "### Floors",
        ]
    else:
        lines = [
            "## 14. Sơ Đồ Tầng & Điểm Đến Chỉ Đường (Đồng Bộ Từ Admin Floor Maps & QR)",
            "",
            "> Mục này trùng khớp với bản đồ đang hiển thị trên màn hình robot và trang QR. "
            "Khi khác các mục phía trên, thông tin vị trí và chỉ đường ở MỤC NÀY là mới nhất và được ưu tiên.",
            "",
            "### Danh sách tầng",
        ]

    for f in floors:
        is_ground = ground is not None and _get(f, "id") == _get(ground, "id")
        note = (" (Ground floor — robot position)" if is_en else " (Tầng Trệt — vị trí Robot)") if is_ground else ""
        lines.append(f"- {_get(f, 'level')}: {_get(f, 'name')}{note}")

    lines += ["", "### Destinations" if is_en else "### Điểm đến & hướng dẫn chỉ đường"]
    for floor in floors:
        floor_dests = [d for d in dests if _get(d, "floor_id") == _get(floor, "id")]
        if not floor_dests:
            continue
        lines.append(f"#### {_get(floor, 'level')} — {_get(floor, 'name')}")
        for d in floor_dests:
            same_floor = ground is not None and _get(floor, "id") == _get(ground, "id")
            if is_en:
                where = "on the ground floor, walk from the robot" if same_floor else f"take the elevator to {_get(floor, 'level')}"
                lines.append(
                    f"- {_get(d, 'name')} (map key: `{_get(d, 'id')}`) — {_get(floor, 'level')}, "
                    f"category {_get(d, 'category') or 'Facility'}, about {_get(d, 'time') or ''} ({_get(d, 'distance') or ''}); {where}."
                )
            else:
                where = "ngay Tầng Trệt, đi bộ từ vị trí Robot" if same_floor else f"đi thang máy lên {_get(floor, 'level')}"
                lines.append(
                    f"- {_get(d, 'name')} (mã bản đồ: `{_get(d, 'id')}`) — nằm tại {_get(floor, 'level')}, "
                    f"nhóm {_get(d, 'category') or 'Tiện ích'}, đi bộ khoảng {_get(d, 'time') or ''} ({_get(d, 'distance') or ''}); {where}."
                )
            steps = " ".join(s for s in effective_steps(d, "en" if is_en else "vi") if s)
            if steps:
                lines.append(f"  - {'Directions' if is_en else 'Đường đi'}: {steps}")
    orphan = [d for d in dests if _get(d, "floor_id") not in floor_by_id]
    for d in orphan:
        lines.append(f"- {_get(d, 'name')} (`{_get(d, 'id')}`)")
    return "\n".join(lines)


def _write_section(file_path: str, body: Optional[str]) -> bool:
    """Chèn / thay / gỡ (body=None) mục đánh dấu. Trả True nếu file đổi."""
    if not os.path.exists(file_path):
        return False
    with open(file_path, "r", encoding="utf-8", errors="replace") as f:
        original = f.read()
    stripped = _BLOCK_RE.sub("\n", original).rstrip() + "\n"
    updated = stripped if body is None else stripped.rstrip() + f"\n\n---\n\n{START_MARKER}\n{body.strip()}\n{END_MARKER}\n"
    if updated == original:
        return False
    with open(file_path, "w", encoding="utf-8") as f:
        f.write(updated)
    return True


def sync_guest_map_to_vault(config: Any, vault_dir: Optional[str] = None, reindex: bool = True) -> Dict[str, Any]:
    """Ghi (hoặc gỡ khi chưa có cấu hình) mục sơ đồ vào 2 file md chính rồi cập nhật ChromaDB."""
    base = _vault_dir(vault_dir)
    active = bool(_get(config, "has_custom_config")) and bool(_get(config, "floors"))
    changed: Dict[str, bool] = {}
    for lang, fname in VAULT_FILES.items():
        body = build_guest_map_markdown(config, lang) if active else None
        changed[lang] = _write_section(os.path.join(base, fname), body)

    legacy = os.path.join(base, LEGACY_FILE)
    legacy_removed = False
    if os.path.exists(legacy):
        os.remove(legacy)
        legacy_removed = True

    if reindex and (any(changed.values()) or legacy_removed):
        try:
            from app.services.rag.obsidian_service import obsidian_service

            obsidian_service.sync_vault_to_chroma()
        except Exception as exc:  # RAG lỗi không được chặn việc lưu bản đồ
            logger.warning(f"[GuestMapSync] Bỏ qua cập nhật ChromaDB: {exc}")
    return {"active": active, "vi_updated": changed["vi"], "en_updated": changed["en"], "legacy_removed": legacy_removed}


def apply_guest_map_to_facilities(facilities: List[Dict[str, Any]], config: Any, is_en: bool) -> List[Dict[str, Any]]:
    """Menu Tiện ích (đọc từ md) khớp với bản đồ: chỉ mở chỉ đường cho điểm có trên sơ đồ, thêm điểm Admin tự tạo."""
    if not (_get(config, "has_custom_config") and _get(config, "floors")):
        return facilities
    dests = _get(config, "destinations", []) or []
    dest_by_id = {_get(d, "id"): d for d in dests}
    dest_ids = set(dest_by_id)
    floor_by_id = {_get(f, "id"): f for f in _get(config, "floors", [])}
    lang = "en" if is_en else "vi"

    out: List[Dict[str, Any]] = []
    for fac in facilities:
        item = dict(fac)  # bản sao: danh sách gốc nằm trong cache theo mtime file md
        if item.get("navigable") and item.get("key") not in dest_ids:
            item["navigable"] = False
        dest = dest_by_id.get(item.get("key"))
        steps = " ".join(s for s in effective_steps(dest, lang) if s) if dest is not None else ""
        if steps:
            # Thẻ Tiện ích hiện cùng lời chỉ đường với bản đồ kiosk / QR (không dùng câu cũ trong md)
            item["knowledge"] = {**(item.get("knowledge") or {}), "transit_hint": steps}
            label = "Directions (map)" if is_en else "Hướng dẫn di chuyển (bản đồ)"
            item["kb_context"] = f"{item.get('kb_context') or item.get('name') or ''}\n- {label}: {steps}".strip()
        out.append(item)

    known = {f.get("key") for f in out}
    for d in dests:
        if _get(d, "id") in known:
            continue
        floor = floor_by_id.get(_get(d, "floor_id"))
        level = _get(floor, "level", "") if floor else ""
        name = _get(d, "name")
        transit = " ".join(s for s in effective_steps(d, "en" if is_en else "vi") if s) or (
            f"Take the elevator to {level}." if is_en else f"Đi thang máy tới {level}."
        )
        out.append(
            {
                "key": _get(d, "id"),
                "name": name,
                "floor_level": level if is_en else str(level).upper(),
                "category": _get(d, "category") or ("Services" if is_en else "Tiện ích"),
                "icon_key": "building",
                "hours": "",
                "desc": f"{level} · {_get(d, 'time') or ''}".strip(" ·"),
                "has_menu_action": False,
                "navigable": True,
                "source_file": "guest_floor_maps.json",
                "kb_context": f"{name} ({level})\n- {'Directions' if is_en else 'Hướng dẫn di chuyển'}: {transit}",
                "knowledge": {
                    "pricing": "Hotel standard" if is_en else "Tiêu chuẩn khách sạn",
                    "summary": (f"{name} is located at {level}." if is_en else f"{name} nằm tại {level}."),
                    "highlights": [],
                    "transit_hint": transit,
                },
            }
        )
    return out
