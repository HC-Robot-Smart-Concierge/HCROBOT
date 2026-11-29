"""Validate saved paths against the same map and zones used by Navigation."""

import math
from pathlib import Path

import yaml
from sqlalchemy import text

from app.services.hardware.ros2_map_utils import ZONE_HARD_MARGIN_M, parse_pgm_pixels
from app.services.zone_geometry import distance_to_polygon, segment_distance, segments_intersect, zone_points

ROUTE_WALL_CLEARANCE_M = 0.25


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


def validate_route_wall_clearance(points, map_yaml: Path) -> None:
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

    radius = ROUTE_WALL_CLEARANCE_M / resolution
    for index, point in enumerate(points, 1):
        dx, dy = point.x - origin_x, point.y - origin_y
        x = (dx * cos_yaw + dy * sin_yaw) / resolution
        y = (-dx * sin_yaw + dy * cos_yaw) / resolution
        col, row = math.floor(x), math.floor(y)
        if not 0 <= col < width or not 0 <= row < height or occupancy(col, row) >= free:
            raise ValueError(f'Điểm {index} của tuyến phải nằm trong ô trống đã quét trên bản đồ.')
        for gy in range(max(0, math.floor(y - radius)), min(height, math.floor(y + radius) + 1)):
            for gx in range(max(0, math.floor(x - radius)), min(width, math.floor(x + radius) + 1)):
                if occupancy(gx, gy) <= occupied:
                    continue
                gap = math.hypot(max(gx - x, x - gx - 1, 0), max(gy - y, y - gy - 1, 0))
                if gap < radius:
                    raise ValueError(f'Điểm {index} của tuyến quá sát tường hoặc vật cản. Chừa ít nhất 25 cm.')
