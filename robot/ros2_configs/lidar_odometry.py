"""Lightweight 2D LiDAR Scan-to-Scan Odometry fallback when ESP32 encoders/IMU are offline.

Uses a fast 2-stage correlative distance-field matcher around the commanded velocity prior.
Runs in < 3 ms per RPLiDAR A1M8 scan (~160-200 rays) with zero extra dependencies beyond stdlib.
"""

from __future__ import annotations

import math
from typing import Iterable, Optional

GRID_RES_M = 0.04
MIN_RANGE_M = 0.18
MAX_RANGE_M = 8.0
MIN_POINTS = 20
MIN_MATCH_RATIO = 0.35
MIN_STOPPED_SCORE_GAIN = 0.05


def _points_to_xy(points: Iterable[dict]) -> list[tuple[float, float]]:
    xy: list[tuple[float, float]] = []
    for pt in points:
        if isinstance(pt, dict):
            dist = pt.get("distance") or 0.0
            angle = pt.get("angle", 0.0)
        elif isinstance(pt, (list, tuple)) and len(pt) >= 2:
            angle, dist = pt[0], pt[1]
        else:
            continue
        if not (MIN_RANGE_M <= dist <= MAX_RANGE_M):
            continue
        rad = math.radians(angle)
        xy.append((dist * math.cos(rad), dist * math.sin(rad)))
    return xy


def _build_score_map(prev_xy: list[tuple[float, float]], res: float = GRID_RES_M) -> dict[tuple[int, int], float]:
    """Build a small 3x3 blurred occupancy lookup map around previous scan endpoints."""
    cells: dict[tuple[int, int], float] = {}
    inv = 1.0 / res
    for x, y in prev_xy:
        gx = int(math.floor(x * inv))
        gy = int(math.floor(y * inv))
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                w = 1.0 if (dx == 0 and dy == 0) else (0.55 if (dx == 0 or dy == 0) else 0.35)
                key = (gx + dx, gy + dy)
                if cells.get(key, 0.0) < w:
                    cells[key] = w
    return cells


def _score_transform(
    curr_xy: list[tuple[float, float]],
    score_map: dict[tuple[int, int], float],
    dx: float,
    dy: float,
    dyaw: float,
    res: float = GRID_RES_M,
) -> float:
    """Score how well current scan transformed into previous frame aligns with score_map.

    If robot moved by (dx, dy, dyaw) in previous base_link frame, a point p_curr observed now
    corresponds to p_prev = R(dyaw) * p_curr + (dx, dy).
    """
    cos_a = math.cos(dyaw)
    sin_a = math.sin(dyaw)
    inv = 1.0 / res
    total = 0.0
    for x, y in curr_xy:
        px = cos_a * x - sin_a * y + dx
        py = sin_a * x + cos_a * y + dy
        total += score_map.get((int(math.floor(px * inv)), int(math.floor(py * inv))), 0.0)
    return total / max(1, len(curr_xy))


class LidarScanOdometry:
    """Estimates incremental (dx, dy, dyaw) between consecutive 2D LiDAR scans."""

    def __init__(self, grid_res_m: float = GRID_RES_M):
        self.grid_res_m = grid_res_m
        self._prev_xy: Optional[list[tuple[float, float]]] = None
        self._prev_score_map: Optional[dict[tuple[int, int], float]] = None

    def reset(self) -> None:
        self._prev_xy = None
        self._prev_score_map = None

    def estimate(
        self,
        points: Iterable[dict],
        dt: float,
        cmd_vx: float = 0.0,
        cmd_wz: float = 0.0,
    ) -> tuple[float, float, float, float]:
        """Return (dx_m, dy_m, dyaw_rad, match_score) in previous robot base_link frame."""
        curr_xy = _points_to_xy(points)
        if len(curr_xy) < MIN_POINTS:
            return 0.0, 0.0, 0.0, 0.0

        if self._prev_xy is None or self._prev_score_map is None:
            self._prev_xy = curr_xy
            self._prev_score_map = _build_score_map(curr_xy, self.grid_res_m)
            return 0.0, 0.0, 0.0, 1.0

        dt_clamped = max(0.02, min(float(dt), 0.6))
        is_commanded_stop = abs(cmd_vx) < 1e-3 and abs(cmd_wz) < 1e-3

        prior_dx = max(-0.20, min(0.20, cmd_vx * dt_clamped))
        prior_dyaw = max(-0.45, min(0.45, cmd_wz * dt_clamped))

        # Stage 1: Coarse search around cmd_vel prior (and around zero in case robot is blocked)
        angle_steps = (-0.12, -0.06, 0.0, 0.06, 0.12)
        dist_steps = (-0.08, -0.04, 0.0, 0.04, 0.08)

        # Always include zero-motion candidate so blocked wheels don't hallucinate motion
        zero_score = _score_transform(curr_xy, self._prev_score_map, 0.0, 0.0, 0.0, self.grid_res_m)
        best_score = zero_score
        best_pose = (0.0, 0.0, 0.0)

        for da in angle_steps:
            cand_yaw = prior_dyaw + da
            for dd in dist_steps:
                cand_dx = prior_dx + dd
                sc = _score_transform(curr_xy, self._prev_score_map, cand_dx, 0.0, cand_yaw, self.grid_res_m)
                if sc > best_score:
                    best_score = sc
                    best_pose = (cand_dx, 0.0, cand_yaw)

        # Stage 2: Fine search around coarse winner
        bx, _, byaw = best_pose
        for da in (-0.025, -0.012, 0.0, 0.012, 0.025):
            for dd in (-0.02, -0.01, 0.0, 0.01, 0.02):
                for dlat in (-0.015, 0.0, 0.015):
                    sc = _score_transform(
                        curr_xy,
                        self._prev_score_map,
                        bx + dd,
                        dlat,
                        byaw + da,
                        self.grid_res_m,
                    )
                    if sc > best_score:
                        best_score = sc
                        best_pose = (bx + dd, dlat, byaw + da)

        self._prev_xy = curr_xy
        self._prev_score_map = _build_score_map(curr_xy, self.grid_res_m)

        if best_score < MIN_MATCH_RATIO or (
            is_commanded_stop and best_score - zero_score < MIN_STOPPED_SCORE_GAIN
        ):
            # Keep the pose when the scans do not establish movement.
            return 0.0, 0.0, 0.0, best_score

        return best_pose[0], best_pose[1], best_pose[2], best_score


def is_autonomous_odom_ready(
    encoder_valid: bool,
    encoder_fault: Optional[str],
    allow_lidar_odom_fallback: bool,
    lidar_live: bool,
) -> bool:
    """Return True when autonomous /cmd_vel has a valid odometry source (encoder or LiDAR fallback)."""
    if encoder_fault:
        return False
    if encoder_valid:
        return True
    return bool(allow_lidar_odom_fallback and lidar_live)
