"""Resolve reusable physical-map routes before workflow dispatch."""
from copy import deepcopy
from app.schemas.workflow import WorkflowRoute


def unconfigured_route_steps(steps):
    return [step for step in steps if step.get('type') == 'FOLLOW_ROUTE'
            and not (step.get('params') or {}).get('route_id')]


def current_route_snapshot(steps, index, map_id):
    """Return the active drawn route from the run's resolved MOVE steps."""
    if index is None or not 0 <= index < len(steps) or not map_id:
        return None

    def route_source(step):
        params = step.get('params') or {}
        if step.get('type') == 'MOVE':
            return params.get('source_route_step_id') or params.get('source_route_id')
        return None

    source = route_source(steps[index])
    if not source:
        return None

    start = end = index
    while start > 0 and route_source(steps[start - 1]) == source:
        if (steps[start - 1].get('params') or {}).get('next_step_id'):
            break
        start -= 1
    while end + 1 < len(steps) and route_source(steps[end + 1]) == source:
        if (steps[end].get('params') or {}).get('next_step_id'):
            break
        end += 1

    points = []
    for step in steps[start:end + 1]:
        params = step.get('params') or {}
        x, y = params.get('target_x'), params.get('target_y')
        if not isinstance(x, (int, float)) or not isinstance(y, (int, float)):
            return None
        points.append({'x': x, 'y': y})
    return {'map_id': map_id, 'points': points, 'point_index': index - start}


# An endless route is sent as a batch of laps that the robot repeats until it is stopped.
# Laps inside one batch join without stopping, so the batch is made long where it can be.
FOREVER_LAPS = 20
FOREVER_POINTS = 200


def _check_forever_is_last(steps, index):
    target = (steps[index].get("params") or {}).get("next_step_id")
    if target == "END" or (target in (None, "") and index == len(steps) - 1):
        return
    raise ValueError("Tuyến lặp vô hạn phải là bước cuối của Làn Xe, vì các bước sau nó không bao giờ chạy tới")


async def resolve_route_steps(steps, repo):
    result = []
    cache = {}
    for position, step in enumerate(steps):
        if step.get("type") != "FOLLOW_ROUTE":
            result.append(deepcopy(step))
            continue
        params = step.get("params") or {}
        route_id = params.get("route_id")
        forever = params.get("repeat_forever") is True
        count = 1 if forever else params.get("repeat_count", 1)
        if not isinstance(route_id, str) or not route_id.strip():
            raise ValueError("Chọn tuyến cho mỗi bước Đi theo tuyến trong Physical Map trước khi chạy.")
        if type(count) is not int or not 1 <= count <= 100:
            raise ValueError("Số vòng của bước Đi theo tuyến phải từ 1 đến 100")
        if route_id not in cache:
            cache[route_id] = await repo.get_by_id(route_id)
        template = cache[route_id]
        if not template or not template.is_active or not (template.execution_config or {}).get("route"):
            raise ValueError(f"Tuyến {route_id} không còn khả dụng; chọn lại tuyến")
        route = WorkflowRoute.model_validate(template.execution_config["route"])
        if forever:
            _check_forever_is_last(steps, position)
            count = max(1, min(FOREVER_LAPS, FOREVER_POINTS // len(route.points)))
        if len(result) + count * len(route.points) > 2000:
            raise ValueError("Workflow sau khi mở tuyến vượt 2000 bước; giảm số vòng")
        for round_index in range(count):
            for index, point in enumerate(route.points):
                first = round_index == 0 and index == 0
                result.append({
                    "step_id": step["step_id"] if first else f"{step['step_id']}::{round_index}::{index}",
                    "type": "MOVE", "title": f"{template.name} · vòng {round_index + 1} · {point.name}",
                    "params": {
                        "source_route_id": route_id, "source_route_step_id": step["step_id"],
                        "map_id": route.map_id, "frame_id": "map",
                        "target_waypoint_id": point.endpoint_id, "target_value": point.endpoint_id or point.id,
                        "waypoint_name": point.name, "target_x": point.x, "target_y": point.y,
                        "target_yaw": point.yaw, "speed": 0.12, "timeout_sec": 120,
                        **({"route_forever": True} if forever else {}),
                    },
                })
        if params.get("next_step_id"):
            result[-1]["params"]["next_step_id"] = params["next_step_id"]
    if len(result) > 2000:
        raise ValueError("Workflow sau khi mở tuyến vượt 2000 bước; giảm số vòng")
    return result
