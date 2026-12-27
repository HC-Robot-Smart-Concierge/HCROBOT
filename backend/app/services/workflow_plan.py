"""Validate a physical execution snapshot before reserving a robot."""
import math
from app.schemas.workflow import WorkflowExecutionConfig
from app.services.workflow_lanes import (
    BATTERY_PRESENTATION_TYPES, battery_lane, check_battery_join, check_battery_lane, split_lanes,
)
from app.services.workflow_routes import resolve_route_steps


NO_CHARGER = "Map chưa có điểm Trạm sạc. Thêm Trạm sạc trong Khu vực của robot cho bước Về trạm sạc gần nhất."
CHARGER_TYPES = {"charger", "dock"}


def runs_on(step, index, steps) -> bool:
    """The branch stops at this step but is not wired to End, so it starts over."""
    params = step.get("params") or {}
    link = params.get("next_step_id")
    return params.get("open_end") is True and (link == "END" or (not link and index == len(steps) - 1))


def is_charger_move(step) -> bool:
    params = step.get("params") or {}
    return step.get("type") == "MOVE" and params.get("target_type") == "CHARGER" and params.get("target_x") is None


def reachable_chargers(points, map_id, *, map_yaml=None):
    """Drop chargers the saved map shows as walls or unknown, instead of failing when the battery is low."""
    from app.services.hardware.ros2_runtime_service import Ros2RuntimeError, ros2_runtime_service
    from app.services.physical_route_geometry import validate_route_wall_clearance
    good, bad = [], []
    for point in points:
        try:
            name = ros2_runtime_service.normalize_map_name(map_id)
            validate_route_wall_clearance([point], map_yaml or (ros2_runtime_service.maps_dir / f"{name}.yaml"), clearance_m=0.25)
        except ValueError:
            bad.append(f"{point.name} ({point.x:.2f}, {point.y:.2f})")
            continue
        except (OSError, KeyError, TypeError, Ros2RuntimeError):
            pass  # no readable map here: the robot checks its own costmap
        good.append(point)
    if not good:
        raise ValueError(f"Trạm sạc nằm trong tường, vùng chưa quét hoặc cách tường dưới 25 cm: {', '.join(bad)}. "
                         "Dời trạm sạc trong Khu vực của robot.")
    return good


async def fill_chargers(steps, repo):
    """Give nearest-charger moves the chargers of the route's map; the robot picks one."""
    from app.repositories.map_repository import MapRepository
    from app.services.hardware.ros2_runtime_service import Ros2RuntimeError, ros2_runtime_service
    from app.services.physical_map_storage import MapStorageError, resolve_map_yaml
    map_id = next((s["params"].get("map_id") for s in steps if s.get("type") == "MOVE"
                   and not is_charger_move(s) and (s.get("params") or {}).get("map_id")), None)
    points = await MapRepository(repo.db).list_waypoints(map_id) if map_id else []
    points = [p for p in points if str(p.type or "").lower() in CHARGER_TYPES]
    if not points:
        raise ValueError(NO_CHARGER)
    map_yaml = None
    if map_id:
        try:
            name = ros2_runtime_service.normalize_map_name(map_id)
            map_yaml = await resolve_map_yaml(
                name, repo.db, ros2_runtime_service.maps_dir, ros2_runtime_service.runtime_dir
            )
        except (Ros2RuntimeError, MapStorageError):
            map_yaml = None
    points = reachable_chargers(points, map_id, map_yaml=map_yaml)
    candidates = [{"target_x": p.x, "target_y": p.y, "target_yaw": p.yaw or 0.0, "waypoint_name": p.name}
                  for p in points]
    for step in steps:
        if is_charger_move(step):
            step["params"].update(candidates[0], map_id=map_id, frame_id="map", charger_candidates=candidates)


async def physical_plan(workflow, repo, *, for_save: bool = False, map_id=None, route_cache=None):
    config = WorkflowExecutionConfig.model_validate(workflow.execution_config or {})
    if config.execution_mode != "ROBOT":
        raise ValueError("Chọn chế độ Điều khiển xe thật trong cấu hình workflow.")
    if not workflow.is_active:
        raise ValueError("Workflow đang tắt.")
    lanes = None
    source = workflow.steps or []
    if not for_save:
        check_battery_join(source, config.event_branches)
    if config.parallel and config.parallel.enabled:
        # Only the vehicle lane reaches the ROS worker; the other two run on the robot screen.
        lanes = split_lanes(source, config.parallel, strict=not for_save, branches=config.event_branches)
        battery = {s["step_id"] for s in lanes["battery"]}
        source = [*lanes["robot"], *lanes["battery"]]
    else:
        check = battery_lane if for_save else check_battery_lane
        battery = {s["step_id"] for s in check(source, config.event_branches)}
    if any(step.get("step_id") not in battery and runs_on(step, i, source) for i, step in enumerate(source)):
        config.repeat_mode = "CONTINUOUS"  # the vehicle branch is not wired to End
    steps = await resolve_route_steps(source, repo, map_id=map_id, route_cache=route_cache)
    if not steps:
        raise ValueError("Workflow cần ít nhất một bước.")
    ids = [s.get("step_id") for s in steps]
    if any(not isinstance(i, str) or not i for i in ids) or len(set(ids)) != len(ids):
        raise ValueError("ID của các bước phải khác nhau và không được trống.")
    if not for_save and any(is_charger_move(s) for s in steps):
        await fill_chargers(steps, repo)
    maps = set()
    for step in steps:
        kind, p = step.get("type"), step.get("params") or {}
        presentation = kind in BATTERY_PRESENTATION_TYPES and step.get("step_id") in battery
        if kind not in {"MOVE", "WAIT"} and not presentation:
            raise ValueError(f"Chế độ xe thật hiện hỗ trợ MOVE, FOLLOW_ROUTE và WAIT; chưa hỗ trợ {kind}.")
        if p.get("next_step_id") not in (None, "", "END", *ids):
            raise ValueError("Bước tiếp theo không tồn tại.")
        if presentation:
            continue
        if kind == "MOVE" and not (for_save and is_charger_move(step)):
            if not isinstance(p.get("map_id"), str) or not p["map_id"].strip():
                raise ValueError("Bước MOVE cần map_id. Hãy chọn tuyến trong Khu vực của robot.")
            if p.get("frame_id", "map") != "map":
                raise ValueError("Điểm đến phải thuộc hệ tọa độ map.")
            for key in ("target_x", "target_y", "target_yaw"):
                value = p.get(key, 0 if key == "target_yaw" else None)
                if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                    raise ValueError(f"Tọa độ {key} không hợp lệ.")
            maps.add(p["map_id"])
        key = "timeout_sec" if kind == "MOVE" else "duration_sec"
        value = p.get(key, 120 if kind == "MOVE" else 5)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not 0 < value <= 3600:
            raise ValueError(f"{key} phải lớn hơn 0 và không quá 3600 giây.")
    if len(maps) != 1:
        raise ValueError("Một lượt chạy xe thật cần các điểm đến trên cùng một map.")
    if map_id and map_id not in maps:
        raise ValueError(f"Các điểm di chuyển của workflow không thuộc map {map_id}.")
    plan = {"steps": steps, "map_id": maps.pop(), "config": config.model_dump()}
    if lanes:
        plan["lanes"] = {"screen": lanes["screen"], "guest": lanes["guest"]}
    return plan
