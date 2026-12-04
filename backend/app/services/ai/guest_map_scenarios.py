"""Tự tạo kịch bản Fast-Path "chỉ đường" cho điểm đến Admin thêm ở Sơ đồ tầng (Floor Maps & QR).

- Điểm đến chưa có kịch bản show_map nào trỏ tới => tạo `scn-map-<mã>` (is_system, hiện trong tab Fast-Path Scenarios).
- Admin sửa kịch bản đó trong Fast-Path (is_custom_edited) => không ghi đè nữa.
- Điểm đến bị xoá khỏi sơ đồ => xoá kịch bản tự tạo; kịch bản Admin đã sửa thì chỉ tắt (is_active=False).
"""

import hashlib
import logging
import re
import unicodedata
from typing import Any, Dict, List, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.scenario import DialogueScenario

logger = logging.getLogger(__name__)

ID_PREFIX = "scn-map-"
SOURCE_TAG = "guest_map"


def _get(obj: Any, key: str, default: Any = None) -> Any:
    return obj.get(key, default) if isinstance(obj, dict) else getattr(obj, key, default)


def _strip_accents(text: str) -> str:
    t = unicodedata.normalize("NFD", text or "").replace("đ", "d").replace("Đ", "D")
    return "".join(ch for ch in t if unicodedata.category(ch) != "Mn").lower()


def scenario_id_for(dest_id: str) -> str:
    # Cột id tối đa 50 ký tự
    sid = f"{ID_PREFIX}{dest_id}"
    if len(sid) <= 50:
        return sid
    return f"{ID_PREFIX}{dest_id[:30]}-{hashlib.md5(dest_id.encode()).hexdigest()[:8]}"


def build_keywords(name: str) -> List[str]:
    """Cụm hỏi đường quanh tên điểm đến (có dấu + không dấu + tiếng Anh). Không dùng tên trơn để câu
    kiểu "phòng họp A mở cửa mấy giờ" không tự mở bản đồ."""
    base = (name or "").split("(")[0].strip().lower()
    bases = [b for b in dict.fromkeys([base, _strip_accents(base)]) if len(b) >= 2]
    kws: List[str] = []
    for b in bases:
        kws += [
            f"{b} ở đâu", f"{b} o dau", f"chỉ đường {b}", f"chi duong {b}", f"chỉ đường đến {b}",
            f"chi duong den {b}", f"chỉ đường tới {b}", f"chi duong toi {b}", f"đường đến {b}", f"duong den {b}",
            f"đường đi {b}", f"duong di {b}", f"đi tới {b}", f"di toi {b}", f"đi đến {b}", f"di den {b}",
            f"dẫn tôi đến {b}", f"dan toi den {b}", f"{b} tầng mấy", f"{b} tang may",
            f"where is {b}", f"directions to {b}", f"way to {b}",
        ]
    return list(dict.fromkeys(kws))


def build_scenario_fields(dest: Any, floor: Any, is_ground: bool) -> Dict[str, Any]:
    name = _get(dest, "name") or _get(dest, "id")
    level = _get(floor, "level", "") if floor is not None else ""
    if is_ground:
        vi = f"Dạ {name} nằm ngay tại {level}. Rora đã mở bản đồ chỉ đường trên màn hình, quý khách đi theo đường dẫn nhé ạ."
        en = f"{name} is right here on {level}. The wayfinding map is now on the screen, please follow the route."
    else:
        vi = f"Dạ {name} nằm tại {level}. Quý khách đi thang máy lên {level} rồi đi theo đường dẫn trên bản đồ đang hiện trên màn hình nhé ạ."
        en = f"{name} is on {level}. Please take the elevator to {level} and follow the route on the map shown on the screen."
    return {
        "title": f"Chỉ đường: {name}",
        "category": "facility",
        "match_keywords": build_keywords(name),
        "match_type": "keyword",
        "response_vi": vi,
        "response_en": en,
        "action_type": "show_map",
        "action_payload": {"destination_key": _get(dest, "id"), "source": SOURCE_TAG},
        "is_fast_path": True,
        # Cụm từ chứa đúng tên điểm đến => cụ thể hơn kịch bản chung (vd "phòng họp" của Business Center, ưu tiên 84)
        "priority": 100,
    }


def _is_auto(record: DialogueScenario) -> bool:
    # Nhận theo tiền tố id: form Fast-Path dựng lại action_payload khi Admin sửa nên không giữ được "source"
    return str(record.id).startswith(ID_PREFIX)


async def sync_guest_map_scenarios(db: AsyncSession, config: Any) -> Dict[str, Any]:
    """Đồng bộ kịch bản Fast-Path chỉ đường theo danh sách điểm đến của sơ đồ. Trả về số bản ghi đổi."""
    active_cfg = bool(_get(config, "has_custom_config")) and bool(_get(config, "floors"))
    floors = _get(config, "floors", []) or []
    dests = (_get(config, "destinations", []) or []) if active_cfg else []
    floor_by_id = {_get(f, "id"): f for f in floors}
    ground = next((f for f in floors if _get(f, "is_ground")), floors[0] if floors else None)

    records = list((await db.execute(select(DialogueScenario))).scalars().all())
    by_id = {r.id: r for r in records}
    # Điểm đến đã có kịch bản show_map khác (vd 37 kịch bản mặc định) => không tạo trùng
    covered = {
        (r.action_payload or {}).get("destination_key")
        for r in records
        if r.action_type == "show_map" and isinstance(r.action_payload, dict) and not _is_auto(r)
    }

    created = updated = removed = disabled = 0
    wanted_ids = set()
    for d in dests:
        dest_id = _get(d, "id")
        if not dest_id or dest_id in covered:
            continue
        sid = scenario_id_for(dest_id)
        wanted_ids.add(sid)
        floor = floor_by_id.get(_get(d, "floor_id"))
        is_ground = ground is not None and floor is not None and _get(floor, "id") == _get(ground, "id")
        fields = build_scenario_fields(d, floor, is_ground)
        rec = by_id.get(sid)
        if rec is None:
            db.add(DialogueScenario(id=sid, is_active=True, is_system=True, is_custom_edited=False, **fields))
            created += 1
        elif not rec.is_custom_edited:
            changed = False
            for k, v in fields.items():
                if getattr(rec, k) != v:
                    setattr(rec, k, v)
                    changed = True
            if not rec.is_active:
                rec.is_active = True
                changed = True
            updated += int(changed)
        elif not rec.is_active:
            rec.is_active = True  # Admin đã sửa, điểm đến có lại trên sơ đồ => bật lại
            updated += 1

    for r in records:
        if not _is_auto(r) or r.id in wanted_ids:
            continue
        if r.is_custom_edited:
            if r.is_active:
                r.is_active = False
                disabled += 1
        else:
            await db.delete(r)
            removed += 1

    result = {"created": created, "updated": updated, "removed": removed, "disabled": disabled}
    if any(result.values()):
        await db.commit()
        from app.services.ai.scenario_service import scenario_service

        await scenario_service.initialize_cache(db)
        logger.info(f"[GuestMapScenarios] {result}")
    return result
