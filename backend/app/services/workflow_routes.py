"""Resolve reusable physical-map routes before workflow dispatch."""
from copy import deepcopy
from app.schemas.workflow import WorkflowRoute


ROUTE_FIELDS = ("route_id", "map_id", "repeat_count", "repeat_forever", "route_bindings")


def unconfigured_route_steps(steps):
    return [step for step in steps if step.get("type") == "FOLLOW_ROUTE"
            and not ((step.get("params") or {}).get("route_id") or (step.get("params") or {}).get("route_bindings"))]


def has_map_bindings(steps):
    return any((step.get("params") or {}).get("route_bindings")
               for step in steps if step.get("type") == "FOLLOW_ROUTE")


async def _route_template(repo, route_id, cache):
    if cache is None:
        return await repo.get_by_id(route_id)
    if route_id not in cache:
        cache[route_id] = await repo.get_by_id(route_id)
    return cache[route_id]


async def route_binding(params, map_id, repo, *, route_cache=None):
    if map_id in (params.get("route_bindings") or {}):
        return params["route_bindings"][map_id]
    if not map_id or (not params.get("route_id") and not params.get("route_bindings")):
        return params
    if not params.get("route_id"):
        return {}
    legacy_map = params.get("map_id")
    if not legacy_map:
        template = await _route_template(repo, params["route_id"], route_cache)
        if template:
            legacy_map = ((template.execution_config or {}).get("route") or {}).get("map_id")
    return params if legacy_map == map_id else {}


async def configured_route_maps(steps, repo, *, route_cache=None):
    maps = set()
    for step in steps:
        if step.get("type") != "FOLLOW_ROUTE":
            continue
        params = step.get("params") or {}
        maps.update(params.get("route_bindings") or {})
        if params.get("route_id"):
            template = await _route_template(repo, params["route_id"], route_cache)
            route = ((template.execution_config or {}).get("route") or {}) if template else {}
            if route.get("map_id"):
                maps.add(route["map_id"])
    return maps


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
    first = steps[start]
    params = first.get('params') or {}
    name = params.get('source_route_name') or (first.get('title') or '').partition(' · vòng ')[0]
    return {'map_id': map_id, 'name': name or params.get('source_route_id'),
            'points': points, 'point_index': index - start}


# An endless route is sent as a batch of laps that the robot repeats until it is stopped.
# Laps inside one batch join without stopping, so the batch is made long where it can be.
FOREVER_LAPS = 20
FOREVER_POINTS = 200


def _check_forever_is_last(steps, index):
    target = (steps[index].get("params") or {}).get("next_step_id")
    if target == "END" or (target in (None, "") and index == len(steps) - 1):
        return
    raise ValueError("Tuyến lặp vô hạn phải là bước cuối của Làn Xe, vì các bước sau nó không bao giờ chạy tới")


async def resolve_route_steps(steps, repo, *, map_id=None, allow_pending=False, route_cache=None):
    result = []
    cache = {} if route_cache is None else route_cache
    for position, step in enumerate(steps):
        if step.get("type") != "FOLLOW_ROUTE":
            result.append(deepcopy(step))
            continue
        params = step.get("params") or {}
        binding = await route_binding(params, map_id, repo, route_cache=cache)
        route_id = binding.get("route_id")
        forever = binding.get("repeat_forever") is True
        count = 1 if forever else binding.get("repeat_count", 1)
        if not isinstance(route_id, str) or not route_id.strip():
            if allow_pending:
                continue
            where = f" trên map {map_id}" if map_id else ""
            raise ValueError(f'Chưa gán tuyến cho bước “{step.get("title") or "Đi theo tuyến"}”{where}. Mở Khu vực của robot để cấu hình.')
        if type(count) is not int or not 1 <= count <= 100:
            raise ValueError("Số vòng của bước Đi theo tuyến phải từ 1 đến 100")
        template = await _route_template(repo, route_id, cache)
        if not template or not template.is_active or not (template.execution_config or {}).get("route"):
            raise ValueError(f"Tuyến {route_id} không còn khả dụng; chọn lại tuyến")
        route = WorkflowRoute.model_validate(template.execution_config["route"])
        if map_id and route.map_id != map_id:
            raise ValueError(f"Tuyến {template.name} không thuộc map {map_id}.")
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
                        "source_route_name": template.name,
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
