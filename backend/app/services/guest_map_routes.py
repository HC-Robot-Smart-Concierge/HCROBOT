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
SLIGHT_TURN_DEG = 60.0  # 30-60 độ => "rẽ nhẹ"
UTURN_DEG = 150.0
DEFAULT_SIZE = (1840.0, 1174.0)

# Ngưỡng theo tỉ lệ cạnh dài của ảnh tầng (không phụ thuộc độ phân giải ảnh)
JITTER_FRAC = 0.025  # điểm lệch khỏi đường thẳng ít hơn => góc bo cong / chấm thừa, bỏ qua
FEW_STEPS_FRAC = 0.08  # đoạn ngắn hơn => "vài bước"
SHORT_FRAC = 0.30  # đoạn ngắn hơn => "một đoạn ngắn"
ARRIVE_FRAC = 0.20  # đoạn cuối sau khi rẽ ngắn hơn => điểm đến nằm ngay chỗ rẽ
END_OF_HALL_FRAC = 0.12  # dừng cách mép ảnh (theo hướng đi) ít hơn => "cuối hành lang"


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


def _simplify(pts: List[Point], tolerance: float) -> List[Point]:
    """Douglas-Peucker: bỏ điểm lệch khỏi đường thẳng ít hơn tolerance (góc bo cong, chấm thừa),
    giữ lại đúng đỉnh góc rẽ => không sinh "rẽ chếch, đi vài bước, rẽ chếch" cho một góc vuông bo tròn."""
    if len(pts) <= 2:
        return list(pts)
    (ax, ay), (bx, by) = pts[0], pts[-1]
    seg = math.hypot(bx - ax, by - ay)
    best_i, best_d = 0, -1.0
    for i in range(1, len(pts) - 1):
        px, py = pts[i]
        d = (abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / seg) if seg > 0 else math.hypot(px - ax, py - ay)
        if d > best_d:
            best_i, best_d = i, d
    if best_d <= tolerance:
        return [pts[0], pts[-1]]
    return _simplify(pts[: best_i + 1], tolerance)[:-1] + _simplify(pts[best_i:], tolerance)


def _segments(pts: List[Point]) -> List[Dict[str, Any]]:
    """Gộp các đoạn gần thẳng hàng; mỗi bước = {turn, slight, px, dir, end}."""
    steps: List[Dict[str, Any]] = []
    for i in range(1, len(pts)):
        dx, dy = pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]
        length = math.hypot(dx, dy)
        if length < 1:
            continue
        turn, slight = None, False
        if steps:
            pdx, pdy = steps[-1]["dir"]
            cross = pdx * dy - pdy * dx
            dot = pdx * dx + pdy * dy
            ang = math.degrees(math.atan2(abs(cross), dot))
            if ang >= UTURN_DEG:
                turn = "back"
            elif ang >= TURN_MIN_DEG:
                turn = "right" if cross > 0 else "left"  # y hướng xuống => cross > 0 là rẽ phải
                slight = ang < SLIGHT_TURN_DEG
        if steps and turn is None:
            steps[-1]["px"] += length
            steps[-1]["dir"] = (dx, dy)
            steps[-1]["end"] = pts[i]
        else:
            steps.append({"turn": turn, "slight": slight, "px": length, "dir": (dx, dy), "end": pts[i]})
    return steps


def _near_wall(step: Dict[str, Any], size: Tuple[float, float]) -> bool:
    """Đoạn đi dừng sát mép bản đồ theo đúng hướng đang đi => tới cuối hành lang."""
    w, h = size
    (dx, dy), (x, y) = step["dir"], step["end"]
    gaps = []
    if abs(dx) >= abs(dy) * 0.5:
        gaps.append(((w - x) if dx > 0 else x) / w)
    if abs(dy) >= abs(dx) * 0.5:
        gaps.append(((h - y) if dy > 0 else y) / h)
    return bool(gaps) and min(gaps) < END_OF_HALL_FRAC


_WORDS = {
    "vi": {
        "left": "rẽ trái", "right": "rẽ phải", "back": "quay lại",
        "slight_left": "rẽ chếch sang trái", "slight_right": "rẽ chếch sang phải",
        "now": " ngay", "then": " rồi ",
        "first": {"hall_end": "đi thẳng đến cuối hành lang", "few": "đi vài bước",
                  "short": "đi thẳng một đoạn ngắn", "long": "đi thẳng dọc hành lang"},
        "after": {"hall_end": "đi đến cuối hành lang", "few": "đi thêm vài bước",
                  "short": "đi thêm một đoạn ngắn", "long": "đi thẳng dọc hành lang"},
    },
    "en": {
        "left": "turn left", "right": "turn right", "back": "turn back",
        "slight_left": "bear left", "slight_right": "bear right",
        "now": " right away", "then": " and ",
        "first": {"hall_end": "walk straight to the end of the corridor", "few": "take a few steps",
                  "short": "walk straight a short way", "long": "walk straight along the corridor"},
        "after": {"hall_end": "walk to the end of the corridor", "few": "take a few more steps",
                  "short": "walk a short way", "long": "walk straight along the corridor"},
    },
}


def _walk_kind(step: Dict[str, Any], size: Tuple[float, float]) -> str:
    frac = step["px"] / max(size)
    if frac < FEW_STEPS_FRAC:
        return "few"
    if _near_wall(step, size):
        return "hall_end"
    return "short" if frac < SHORT_FRAC else "long"


def describe_route(pts: List[Point], total_m: Optional[float] = None, lang: str = "vi",
                   size: Optional[Tuple[float, float]] = None) -> str:
    """Các bước đi theo hình dạng đường vẽ: "đi thẳng đến cuối hành lang, rẽ trái rồi đi thêm một đoạn ngắn, rẽ phải".
    Đoạn cuối ngắn sau khi rẽ => dừng ở câu rẽ (câu gọi nối thêm "là tới <điểm đến>").
    total_m giữ để tương thích, không còn dùng (không tự sinh số mét)."""
    size = (float(size[0] or DEFAULT_SIZE[0]), float(size[1] or DEFAULT_SIZE[1])) if size else DEFAULT_SIZE
    steps = _segments(_simplify(pts, JITTER_FRAC * max(size)))
    if not steps:
        return ""
    words = _WORDS["en" if lang == "en" else "vi"]
    long_side = max(size)
    parts: List[str] = []
    skipped_first = False
    if len(steps) > 1 and steps[0]["px"] / long_side < FEW_STEPS_FRAC:
        skipped_first = True  # vừa ra thang máy / rời robot đã rẽ => "rẽ phải ngay"
    else:
        parts.append(words["first"][_walk_kind(steps[0], size)])
    for i, s in enumerate(steps[1:], start=1):
        key = s["turn"]
        if s["slight"] and key in ("left", "right"):
            key = f"slight_{key}"
        phrase = words[key] + (words["now"] if skipped_first and i == 1 else "")
        is_last = i == len(steps) - 1
        if not (is_last and s["px"] / long_side < ARRIVE_FRAC):
            phrase += words["then"] + words["after"][_walk_kind(s, size)]
        parts.append(phrase)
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
    g_size = (_get(ground, "width", None) or DEFAULT_SIZE[0], _get(ground, "height", None) or DEFAULT_SIZE[1])
    leg1_vi = describe_route(leg1_pts, None, "vi", g_size)
    leg1_en = describe_route(leg1_pts, None, "en", g_size)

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
        size = (_get(floor, "width", None) or DEFAULT_SIZE[0], _get(floor, "height", None) or DEFAULT_SIZE[1])
        leg2_vi = describe_route(leg2_pts, None, "vi", size)
        leg2_en = describe_route(leg2_pts, None, "en", size)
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
                "step1": (f"Chặng 1: Từ vị trí Robot, {leg1_vi} là tới Thang máy, bấm {up_vi} {level}." if leg1_vi
                          else f"Chặng 1: Từ vị trí Robot đi tới Thang máy rồi bấm {up_vi} {level}."),
                "step2": f"Chặng 2: Ra khỏi thang máy tại {level}, {leg2_vi or 'đi theo đường dẫn trên bản đồ'} là tới {name}.",
                "step1_en": (f"Step 1: From the robot, {leg1_en} to reach the elevator, then go {up_en} to {level}." if leg1_en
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
