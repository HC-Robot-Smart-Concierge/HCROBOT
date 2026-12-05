"""Split a parallel workflow into the vehicle lane, the screen lane and the guest branch.

Links follow the same rules as frontend/src/utils/workflowFlow.js. Each lane is returned
with explicit links, because taking a subset of the flat list changes what "next" means.
"""
from copy import deepcopy

END = "END"
ROBOT_TYPES = {"MOVE", "FOLLOW_ROUTE", "WAIT"}
SCREEN_TYPES = {"SHOW", "SPEAK", "WAIT"}
BATTERY_PRESENTATION_TYPES = {"SPEAK", "SHOW"}
BATTERY_TYPES = ROBOT_TYPES | BATTERY_PRESENTATION_TYPES
GUEST_TYPES = {"GREET", "SPEAK", "COMMUNICATE", "LISTEN", "CHOICE", "SHOW",
               "RECOMMEND", "CREATE_REQUEST", "FEEDBACK", "WAIT"}
LANE_NAMES = {"robot": "Làn Xe", "screen": "Làn Màn hình", "guest": "Nhánh gặp khách",
              "battery": "Nhánh pin yếu"}
LANE_TYPES = {"robot": ROBOT_TYPES, "screen": SCREEN_TYPES, "guest": GUEST_TYPES,
              "battery": BATTERY_TYPES}


def _resolve(steps, index, target):
    if target in (None, ""):
        return steps[index + 1]["step_id"] if index + 1 < len(steps) else END
    return target


def _choice_options(step):
    options = (step.get("params") or {}).get("options")
    if not isinstance(options, list):
        return []
    return [o for o in options if isinstance(o, dict) and (o.get("id") or o.get("label"))]


def _explicit(steps, index):
    """A copy of one step whose outgoing links no longer depend on list order."""
    step = deepcopy(steps[index])
    params = step.setdefault("params", {})
    if step.get("type") != "CHOICE":
        params["next_step_id"] = _resolve(steps, index, params.get("next_step_id"))
        return step
    for option in _choice_options(step):
        option["next_step_id"] = _resolve(steps, index, option.get("next_step_id"))
    cancel = params.get("cancel_next_step_id")
    params["cancel_next_step_id"] = _resolve(steps, index, END if cancel is None else cancel)
    timeout = params.get("timeout_next_step_id")
    params["timeout_next_step_id"] = (params["cancel_next_step_id"] if timeout is None
                                      else _resolve(steps, index, timeout))
    return step


def _targets(step):
    params = step.get("params") or {}
    if step.get("type") != "CHOICE":
        targets = [params.get("next_step_id")]
        if step.get("type") == "COMMUNICATE" and params.get("skip_feedback_next_step_id"):
            targets.append(params["skip_feedback_next_step_id"])
        return targets
    return [*(o.get("next_step_id") for o in _choice_options(step)),
            params.get("timeout_next_step_id"), params.get("cancel_next_step_id")]


def _return_to_ads(step, screen):
    """A guest step wired back to the ads ends the talk; the screen resumes at that ad."""
    params = step["params"]
    params.pop("return_step_id", None)
    params.pop("skip_feedback_return_step_id", None)
    if params.get("skip_feedback_next_step_id") in screen:
        params["skip_feedback_return_step_id"] = params["skip_feedback_next_step_id"]
        params["skip_feedback_next_step_id"] = END
    for owner, key in [(params, "next_step_id"), (params, "timeout_next_step_id"),
                       (params, "cancel_next_step_id"), *((o, "next_step_id") for o in _choice_options(step))]:
        if owner.get(key) in screen:
            params.setdefault("return_step_id", owner[key])
            owner[key] = END


def _reach(steps, entry, screen=()):
    """Explicit copies of every step reachable from entry, entry first."""
    index_of = {step.get("step_id"): i for i, step in enumerate(steps)}
    if entry not in index_of:
        raise ValueError("Bước bắt đầu của làn song song không tồn tại.")
    queue, seen, lane = [entry], {entry}, []
    while queue:
        step = _explicit(steps, index_of[queue.pop(0)])
        _return_to_ads(step, screen)
        lane.append(step)
        for target in _targets(step):
            if target == END:
                continue
            if target not in index_of:
                raise ValueError("Bước tiếp theo không tồn tại.")
            if target not in seen:
                seen.add(target)
                queue.append(target)
    return lane


def battery_lane(steps, branches):
    """Steps run instead of the route when the battery is low; empty without such a branch."""
    branch = next((b for b in branches or [] if b.event == "LOW_BATTERY"), None)
    if not branch or branch.next_step_id == END:
        return []
    lane = _reach(steps, branch.next_step_id)
    if branch.parallel_step_id:
        reached = {step["step_id"] for step in lane}
        lane.extend(step for step in _reach(steps, branch.parallel_step_id) if step["step_id"] not in reached)
    return lane


def check_battery_join(steps, branches):
    branch = next((b for b in branches or [] if b.event == "LOW_BATTERY"), None)
    if not branch or not branch.parallel_step_id:
        return
    by_id = {step["step_id"]: step for step in steps}
    first = by_id.get(branch.next_step_id, {})
    second = by_id.get(branch.parallel_step_id, {})
    if {first.get("type"), second.get("type")} != BATTERY_PRESENTATION_TYPES:
        raise ValueError("Nhánh pin yếu song song cần một bước SPEAK và một bước SHOW.")
    target = (first.get("params") or {}).get("next_step_id")
    if (not isinstance(target, str) or target != (second.get("params") or {}).get("next_step_id")
            or target not in by_id or by_id[target].get("type") not in ROBOT_TYPES):
        raise ValueError("Nối SPEAK và SHOW tới cùng một bước của xe, ví dụ Về trạm sạc.")


def check_battery_lane(steps, branches):
    lane = battery_lane(steps, branches)
    drive = {s["step_id"] for s in _reach(steps, steps[0].get("step_id"))} if steps else set()
    for step in lane:
        if step["step_id"] in drive:
            raise ValueError(f"Bước \"{step.get('title')}\" đang nằm trong cả Làn Xe và Nhánh pin yếu.")
        if step.get("type") not in BATTERY_TYPES:
            raise ValueError(f"Nhánh pin yếu không chạy được bước {step.get('type')}.")
    return lane


def split_lanes(steps, parallel, strict=True, branches=()):
    """strict=False is for saving a draft: missing entries and unwired steps are allowed."""
    if not steps:
        return {"robot": [], "screen": [], "guest": []}
    if strict and not parallel.screen_step_id:
        raise ValueError("Làn Màn hình chưa có bước nào. Kéo dây từ Trigger tới bước phát quảng cáo.")
    # The guest branch is optional: without it the vehicle drives and shows ads, and a
    # person on the route is handled as an obstacle.
    screen = _reach(steps, parallel.screen_step_id) if parallel.screen_step_id else []
    ads = {step["step_id"] for step in screen}
    lanes = {
        "robot": _reach(steps, steps[0].get("step_id")),
        "screen": screen,
        "guest": _reach(steps, parallel.guest_step_id, ads) if parallel.guest_step_id else [],
    }
    lanes["battery"] = battery_lane(steps, branches)
    owner = {}
    for name, lane in lanes.items():
        for step in lane:
            if step["step_id"] in owner:
                raise ValueError(f"Bước \"{step.get('title')}\" đang nằm trong cả "
                                 f"{LANE_NAMES[owner[step['step_id']]]} và {LANE_NAMES[name]}.")
            owner[step["step_id"]] = name
            if step.get("type") not in LANE_TYPES[name]:
                raise ValueError(f"{LANE_NAMES[name]} không chạy được bước {step.get('type')}.")
    if strict:
        unwired = [s.get("title") or s.get("step_id") for s in steps if s.get("step_id") not in owner]
        if unwired:
            raise ValueError(f"Bước chưa nối vào làn nào: {', '.join(unwired)}.")
        if not any(s.get("type") == "FOLLOW_ROUTE" for s in lanes["robot"]):
            raise ValueError("Làn Xe cần ít nhất một bước Đi theo tuyến.")
    return lanes
