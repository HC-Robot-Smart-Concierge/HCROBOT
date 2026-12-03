"""Sinh lời chỉ đường từ chính đường Admin vẽ (Floor Maps & QR).

Đường vẽ là nguồn duy nhất: kiosk (chữ + giọng đọc), trang QR, Knowledge Vault md (RAG) và
kịch bản Fast-Path cùng dùng lời chỉ đường sinh ra ở đây. Admin sửa điểm uốn => lời chỉ đường đổi theo.

Điểm đi giống hệt buildOrthogonalSvgPath ở frontend: có điểm uốn => đi qua; không có => gấp khúc vuông góc.
Rẽ trái/phải tính theo hướng đang đi (toạ độ ảnh, trục y hướng xuống), nên không phụ thuộc cách xoay bản đồ.
"""

import math
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

Point = Tuple[float, float]

TURN_MIN_DEG = 30.0  # nhỏ hơn => coi như đi thẳng (gộp đoạn)
UTURN_DEG = 150.0


def _get(obj: Any, key: str, default: Any = None) -> Any:
    return obj.get(key, default) if isinstance(obj, dict) else getattr(obj, key, default)


def _pt(p: Any) -> Optional[Point]:
    if p is None:
        return None
    try:
        return float(_get(p, "x")), float(_get(p, "y"))
    except (TypeError, ValueError):
        return None


def route_points(start: Any, end: Any, waypoints: Sequence[Any] = ()) -> List[Point]:
    a, b = _pt(start), _pt(end)
    if a is None or b is None:
        return []
    wps = [p for p in (_pt(w) for w in (waypoints or [])) if p is not None]
    if wps:
        pts = [a, *wps, b]
    elif a[0] == b[0] or a[1] == b[1]:
        pts = [a, b]
    else:
        mid_x = round((a[0] + b[0]) / 2)
        pts = [a, (mid_x, a[1]), (mid_x, b[1]), b]
    # bỏ điểm trùng liên tiếp
    out: List[Point] = []
    for p in pts:
        if not out or math.hypot(p[0] - out[-1][0], p[1] - out[-1][1]) > 0.5:
            out.append(p)
    return out


def parse_meters(text: Optional[str]) -> Optional[float]:
    m = re.search(r"(\d+(?:[.,]\d+)?)\s*m\b", str(text or "").lower())
    return float(m.group(1).replace(",", ".")) if m else None


def _segments(pts: List[Point]) -> List[Dict[str, Any]]:
    """Gộp các đoạn gần thẳng hàng; mỗi bước = {turn: None|'left'|'right'|'back', px: độ dài}."""
    steps: List[Dict[str, Any]] = []
    for i in range(1, len(pts)):
        dx, dy = pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]
        length = math.hypot(dx, dy)
        if length < 1:
            continue
        turn = None
        if steps:
            pdx, pdy = steps[-1]["dir"]
            cross = pdx * dy - pdy * dx
            dot = pdx * dx + pdy * dy
            ang = math.degrees(math.atan2(abs(cross), dot))
            if ang >= UTURN_DEG:
                turn = "back"
            elif ang >= TURN_MIN_DEG:
                turn = "right" if cross > 0 else "left"  # y hướng xuống => cross > 0 là rẽ phải
        if steps and turn is None:
            steps[-1]["px"] += length
            steps[-1]["dir"] = (dx, dy)
        else:
            steps.append({"turn": turn, "px": length, "dir": (dx, dy)})
    return steps


def _fmt_m(meters: Optional[float]) -> Optional[int]:
    if meters is None:
        return None
    return max(5, int(round(meters / 5.0) * 5)) if meters >= 3 else None


def describe_route(pts: List[Point], total_m: Optional[float], lang: str = "vi") -> str:
    """Các bước đi: "đi thẳng khoảng 20m, rẽ trái, đi tiếp khoảng 10m"."""
    steps = _segments(pts)
    if not steps:
        return ""
    total_px = sum(s["px"] for s in steps) or 1.0
    is_en = lang == "en"
    parts: List[str] = []
    for i, s in enumerate(steps):
        m = _fmt_m(total_m * s["px"] / total_px) if total_m else None
        dist = (f" about {m}m" if is_en else f" khoảng {m}m") if m else ""
        if i == 0:
            parts.append(("walk straight" if is_en else "đi thẳng") + dist)
            continue
        turn_word = {
            "left": "turn left" if is_en else "rẽ trái",
            "right": "turn right" if is_en else "rẽ phải",
            "back": "turn back" if is_en else "quay lại",
        }[s["turn"]]
        parts.append(f"{turn_word}, " + ("continue" if is_en else "đi tiếp") + dist)
    return ", ".join(parts)


def build_route_texts(config: Any) -> Dict[str, Dict[str, str]]:
    """{dest_id: {step1, step2, step1_en, step2_en}} sinh từ đường vẽ hiện tại."""
    floors = list(_get(config, "floors", []) or [])
    if not floors:
        return {}
    ground = next((f for f in floors if _get(f, "is_ground")), floors[0])
    floor_by_id = {_get(f, "id"): f for f in floors}
    g_level = _get(ground, "level", "")

    leg1_pts = route_points(_get(ground, "robot_coords"), _get(ground, "elevator_coords"),
                            _get(ground, "ground_to_elevator_waypoints", []))
    leg1_vi = describe_route(leg1_pts, None, "vi")
    leg1_en = describe_route(leg1_pts, None, "en")

    out: Dict[str, Dict[str, str]] = {}
    for d in _get(config, "destinations", []) or []:
        floor = floor_by_id.get(_get(d, "floor_id"))
        if floor is None:
            continue
        name = _get(d, "name")
        level = _get(floor, "level", "")
        same_floor = _get(floor, "id") == _get(ground, "id")
        start = _get(ground, "robot_coords") if same_floor else _get(floor, "elevator_coords")
        leg2_pts = route_points(start, _get(d, "coords"), _get(d, "waypoints", []))
        # Không tự sinh số mét: chỉ nêu các bước đi thẳng / rẽ theo đường vẽ
        leg2_vi = describe_route(leg2_pts, None, "vi")
        leg2_en = describe_route(leg2_pts, None, "en")
        if same_floor:
            out[_get(d, "id")] = {
                "step1": f"Từ vị trí Robot tại {g_level}, {leg2_vi or 'đi theo đường dẫn trên bản đồ'} là tới {name}.",
                "step2": "",
                "step1_en": f"From the robot on {g_level}, {leg2_en or 'follow the route on the map'} to reach {name}.",
                "step2_en": "",
            }
        else:
            # Tầng hầm (số tầng nhỏ hơn Tầng Trệt) => bấm xuống, còn lại => bấm lên
            going_down = (_get(floor, "floor_number", 0) or 0) < (_get(ground, "floor_number", 0) or 0)
            up_vi = "xuống" if going_down else "lên"
            up_en = "down" if going_down else "up"
            out[_get(d, "id")] = {
                "step1": (f"Chặng 1: Từ vị trí Robot, {leg1_vi} tới Thang máy rồi bấm {up_vi} {level}." if leg1_vi
                          else f"Chặng 1: Từ vị trí Robot đi tới Thang máy rồi bấm {up_vi} {level}."),
                "step2": f"Chặng 2: Ra khỏi thang máy tại {level}, {leg2_vi or 'đi theo đường dẫn trên bản đồ'} là tới {name}.",
                "step1_en": (f"Step 1: From the robot, {leg1_en} to the elevator and go {up_en} to {level}." if leg1_en
                             else f"Step 1: From the robot, walk to the elevator and go {up_en} to {level}."),
                "step2_en": f"Step 2: Exit the elevator on {level}, {leg2_en or 'follow the route on the map'} to reach {name}.",
            }
    return out


def apply_route_texts(config: Any) -> Any:
    """Gắn auto_step*_text vào từng điểm đến (pydantic model hoặc dict), trả lại chính config."""
    texts = build_route_texts(config)
    for d in _get(config, "destinations", []) or []:
        t = texts.get(_get(d, "id"), {})
        for field, key in (("auto_step1_text", "step1"), ("auto_step2_text", "step2"),
                           ("auto_step1_text_en", "step1_en"), ("auto_step2_text_en", "step2_en")):
            value = t.get(key) or None
            if isinstance(d, dict):
                d[field] = value
            else:
                setattr(d, field, value)
    return config


def effective_steps(dest: Any, lang: str = "vi") -> Tuple[str, str]:
    """Lời chỉ đường dùng thật: Admin tự nhập > tự sinh từ đường vẽ."""
    if lang == "en":
        return (
            (_get(dest, "step1_text_en") or "").strip() or (_get(dest, "auto_step1_text_en") or ""),
            (_get(dest, "step2_text_en") or "").strip() or (_get(dest, "auto_step2_text_en") or ""),
        )
    return (
        (_get(dest, "step1_text") or "").strip() or (_get(dest, "auto_step1_text") or ""),
        (_get(dest, "step2_text") or "").strip() or (_get(dest, "auto_step2_text") or ""),
    )
