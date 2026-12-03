"""Choose a stop outside a labeled room on the saved physical map."""
import math
from types import SimpleNamespace

from app.services.physical_route_geometry import route_keepout_overlap, validate_route_wall_clearance
from app.services.zone_geometry import distance_to_polygon, point_in_zone, zone_points

ROOM_OFFSET_M = 0.25
STOP_CLEARANCE_M = 0.25


def room_stop_candidates(room):
    polygon = zone_points(room)
    edges = list(zip(polygon, polygon[1:] + polygon[:1]))
    winding = 1 if sum(a[0] * b[1] - a[1] * b[0] for a, b in edges) > 0 else -1
    for a, b in sorted(edges, key=lambda edge: math.dist(*edge), reverse=True):
        dx, dy = b[0] - a[0], b[1] - a[1]
        length = math.hypot(dx, dy)
        if not length:
            continue
        nx, ny = winding * dy / length, -winding * dx / length
        yaw = math.atan2(-ny, -nx)
        count = min(41, 2 * math.ceil(length / 0.3) + 1)
        fractions = [(index + 0.5) / count for index in range(count)]
        for fraction in sorted(fractions, key=lambda value: abs(value - 0.5)):
            x = a[0] + fraction * dx + ROOM_OFFSET_M * nx
            y = a[1] + fraction * dy + ROOM_OFFSET_M * ny
            if math.isclose(distance_to_polygon(x, y, polygon), ROOM_OFFSET_M, abs_tol=1e-8):
                yield SimpleNamespace(x=x, y=y, yaw=yaw)


def find_room_stop(room, zones, map_yaml):
    restricted = [zone for zone in zones if zone.id != room.id and zone.type in {'KEEP_OUT', 'NO_STOP', 'ROOM'}]
    for point in room_stop_candidates(room):
        if any(route_keepout_overlap([point], zone) or point_in_zone(point.x, point.y, zone) for zone in restricted):
            continue
        try:
            validate_route_wall_clearance([point], map_yaml, clearance_m=STOP_CLEARANCE_M)
        except ValueError:
            continue
        return point
    return None
