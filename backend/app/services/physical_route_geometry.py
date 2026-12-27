"""Validate saved paths against the same map and zones used by Navigation."""

import math
from itertools import groupby
from pathlib import Path
from types import SimpleNamespace

import yaml
from sqlalchemy import text

from app.services.hardware.ros2_map_utils import ZONE_HARD_MARGIN_M, parse_pgm_pixels
from app.services.zone_geometry import distance_to_polygon, segment_distance, segments_intersect, zone_points

ROUTE_WALL_CLEARANCE_M = 0.15


async def lock_route_geometry(db, map_id: str) -> None:
    # Route and keepout writes check each other. Serialize their checks and commits per map.
    if db.get_bind().dialect.name == 'postgresql':
        await db.execute(text("SELECT pg_advisory_xact_lock(hashtext('physical-route'), hashtext(:map_id))"),
                         {'map_id': map_id})


def route_keepout_overlap(points, zone) -> str | None:
    """Return the first point or leg touching the zone or its hard Nav2 padding."""
    if (zone.type or 'KEEP_OUT') != 'KEEP_OUT':
        return None
    polygon = zone_points(zone)
    coordinates = [(point.x, point.y) for point in points]
    for index, point in enumerate(coordinates, 1):
        if distance_to_polygon(*point, polygon) <= ZONE_HARD_MARGIN_M:
            return f'điểm {index}'
    for index, (a, b) in enumerate(zip(coordinates, coordinates[1:]), 1):
        for c, d in zip(polygon, polygon[1:] + polygon[:1]):
            if segments_intersect(a, b, c, d) or min(
                    segment_distance(*c, a, b), segment_distance(*d, a, b),
                    segment_distance(*a, c, d), segment_distance(*b, c, d)) <= ZONE_HARD_MARGIN_M:
                return f'chặng {index}–{index + 1}'
    return None


def _point_cell_gap(point, col, row):
    x, y = point
    return math.hypot(max(col - x, x - col - 1, 0), max(row - y, y - row - 1, 0))


def _segment_cell_gap(a, b, col, row):
    corners = [(col, row), (col + 1, row), (col + 1, row + 1), (col, row + 1)]
    if any(segments_intersect(a, b, c, d) for c, d in zip(corners, corners[1:] + corners[:1])):
        return 0.0
    return min(_point_cell_gap(a, col, row), _point_cell_gap(b, col, row),
               *(segment_distance(*corner, a, b) for corner in corners))


def validate_route_wall_clearance(points, map_yaml: Path, *, clearance_m: float = ROUTE_WALL_CLEARANCE_M,
                                  check_legs: bool = True) -> None:
    meta = yaml.safe_load(map_yaml.read_text(encoding='utf-8'))
    width, height, _, pixels = parse_pgm_pixels(map_yaml.parent / meta['image'])
    resolution = float(meta['resolution'])
    origin_x, origin_y, yaw = meta['origin']
    if not math.isfinite(resolution) or resolution <= 0:
        raise ValueError('Độ phân giải bản đồ không hợp lệ.')
    free = float(meta.get('free_thresh', 0.196))
    occupied = float(meta.get('occupied_thresh', 0.65))
    negate = bool(meta.get('negate', 0))
    cos_yaw, sin_yaw = math.cos(yaw), math.sin(yaw)

    def occupancy(col, row):
        value = pixels[(height - 1 - row) * width + col] / 255
        return value if negate else 1.0 - value

    def grid_point(point):
        dx, dy = point.x - origin_x, point.y - origin_y
        return (dx * cos_yaw + dy * sin_yaw) / resolution, (-dx * sin_yaw + dy * cos_yaw) / resolution

    radius = clearance_m / resolution
    clearance_cm = round(clearance_m * 100)
    coordinates = [grid_point(point) for point in points]
    checked_points = set()
    for index, (x, y) in enumerate(coordinates, 1):
        if (x, y) in checked_points:
            continue
        checked_points.add((x, y))
        col, row = math.floor(x), math.floor(y)
        if not 0 <= col < width or not 0 <= row < height or occupancy(col, row) >= free:
            raise ValueError(f'Điểm {index} của tuyến phải nằm trong ô trống đã quét trên bản đồ.')
        for gy in range(max(0, math.floor(y - radius)), min(height, math.floor(y + radius) + 1)):
            for gx in range(max(0, math.floor(x - radius)), min(width, math.floor(x + radius) + 1)):
                if occupancy(gx, gy) <= occupied:
                    continue
                if _point_cell_gap((x, y), gx, gy) < radius - 1e-9:
                    raise ValueError(f'Điểm {index} của tuyến quá sát tường hoặc vật cản (dưới {clearance_cm} cm).')

    if not check_legs:
        return  # Nav2 plans the path between independent MOVE targets.
    checked_legs = set()
    for index, (a, b) in enumerate(zip(coordinates, coordinates[1:]), 1):
        if a == b or (a, b) in checked_legs:
            continue
        checked_legs.add((a, b))
        for row in range(max(0, math.floor(min(a[1], b[1]) - radius)),
                         min(height, math.floor(max(a[1], b[1]) + radius) + 1)):
            for col in range(max(0, math.floor(min(a[0], b[0]) - radius)),
                             min(width, math.floor(max(a[0], b[0]) + radius) + 1)):
                value = occupancy(col, row)
                if value < free:
                    continue
                gap = _segment_cell_gap(a, b, col, row)
                if value > occupied and gap < radius - 1e-9:
                    raise ValueError(f'Chặng {index}–{index + 1} của tuyến cắt hoặc cách tường/vật cản dưới {clearance_cm} cm. '
                                     'Hãy thêm điểm trung gian đi vòng.')
                if value <= occupied and gap == 0:
                    raise ValueError(f'Chặng {index}–{index + 1} của tuyến đi qua vùng chưa quét. '
                                     'Hãy đổi tuyến qua phần bản đồ đã quét.')


def validate_run_routes(steps, map_id: str, maps_dir: Path, zones, *, map_yaml: Path | None = None) -> None:
    """Recheck the path sent to FollowPath, including joins between iterations."""
    from app.services.hardware.ros2_runtime_service import Ros2RuntimeError, Ros2RuntimeService

    def source(step):
        params = step.get('params') or {}
        return (params.get('source_route_step_id') or params.get('source_route_id')) if step['type'] == 'MOVE' else None

    if map_yaml and map_yaml.is_file():
        destinations = [SimpleNamespace(x=s['params']['target_x'], y=s['params']['target_y']) for s in steps
                        if s['type'] == 'MOVE' and not source(s)]
        if destinations:
            try:
                validate_route_wall_clearance(destinations, map_yaml, check_legs=False)
            except (OSError, KeyError, TypeError, yaml.YAMLError, IndexError) as exc:
                raise ValueError(f'Chưa đọc được bản đồ “{map_id}” để kiểm tra điểm đến.') from exc
    for route, group in groupby(steps, key=source):
        if route is None:
            continue
        points = [SimpleNamespace(x=step['params']['target_x'], y=step['params']['target_y']) for step in group]
        try:
            name = Ros2RuntimeService.normalize_map_name(map_id)
            validate_route_wall_clearance(points, map_yaml or (maps_dir / f'{name}.yaml'))
        except (OSError, KeyError, TypeError, yaml.YAMLError, Ros2RuntimeError) as exc:
            raise ValueError(f'Chưa đọc được bản đồ “{map_id}” để kiểm tra tuyến trước khi chạy.') from exc
        for zone in zones:
            overlap = route_keepout_overlap(points, zone)
            if overlap:
                raise ValueError(f'Tuyến có {overlap} chạm vùng cấm “{zone.name}”. Hãy chỉnh lại tuyến trước khi chạy.')
