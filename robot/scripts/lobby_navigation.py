"""Route demo goals through the collision geometry in the Gazebo lobby."""

from functools import lru_cache
from pathlib import Path
from xml.etree import ElementTree
import math

try:
    from .nav_planner import PlanGrid, plan_path, zones_of_type
except ImportError:
    from nav_planner import PlanGrid, plan_path, zones_of_type


RESOLUTION = 0.05
WORLD_PATH = Path(__file__).resolve().parent.parent / "worlds" / "hotel_room.world"


@lru_cache(maxsize=1)
def lobby_occupancy():
    architecture = ElementTree.parse(WORLD_PATH).find("./world/model[@name='hotel_lobby_architecture']")
    floor = architecture.find("./link[@name='lobby_floor']/visual/geometry/box/size")
    width, height, _ = map(float, floor.text.split())
    cols, rows = round(width / RESOLUTION), round(height / RESOLUTION)
    grid = bytearray(cols * rows)

    for link in architecture.findall("link"):
        size = link.find("./collision[@name='footprint']/geometry/box/size")
        if size is None:
            continue
        x, y, *_ = map(float, link.findtext("pose").split())
        w, h, _ = map(float, size.text.split())
        col_start = max(0, math.floor(round((x - w / 2) / RESOLUTION, 8)))
        col_end = min(cols, math.ceil(round((x + w / 2) / RESOLUTION, 8)))
        row_start = max(0, math.floor(round((y - h / 2) / RESOLUTION, 8)))
        row_end = min(rows, math.ceil(round((y + h / 2) / RESOLUTION, 8)))
        for row in range(row_start, row_end):
            grid[row * cols + col_start:row * cols + col_end] = bytes([100]) * (col_end - col_start)
    return grid, cols, rows


def plan_lobby_route(start, goal, zones):
    grid, cols, rows = lobby_occupancy()
    if not (0 <= goal[0] < cols * RESOLUTION and 0 <= goal[1] < rows * RESOLUTION):
        return None
    planner = PlanGrid(grid, cols, rows, RESOLUTION, 0, 0, zones_of_type(zones, "KEEP_OUT"))
    if not planner.is_free(*planner.to_cell(*goal)):
        return None
    path, _ = plan_path(planner, start, goal)
    return path
