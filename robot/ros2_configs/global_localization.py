"""Global 2D LiDAR scan matching and safe active-relocalization helpers.

Pure NumPy/Python module (no ROS dependency) used by localization_manager.py to:
  1. Build a smooth likelihood field and safe free-space grid from OccupancyGrid.
  2. Find globally matching robot poses (coarse-to-fine + NMS + scan_match verify).
  3. Evaluate safe spin/advance clearances from raw LaserScan ranges.
  4. Disambiguate symmetric candidate poses after a short odom-tracked probe move.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
import math
from typing import List, Optional, Sequence, Tuple

import numpy as np

from localization_logic import Grid, OCCUPIED, scan_match

MATCH_UNIQUE = "UNIQUE"
MATCH_AMBIGUOUS = "AMBIGUOUS"
MATCH_NOT_FOUND = "NOT_FOUND"

FREE_MAX = 25


@dataclass(frozen=True)
class PoseCandidate:
    x: float
    y: float
    yaw: float
    score: float
    weak_sector: float
    coarse_score: float = 0.0

    def to_dict(self) -> dict:
        return {
            "x": round(self.x, 3),
            "y": round(self.y, 3),
            "yaw": round(self.yaw, 3),
            "score": round(self.score, 3),
            "weak_sector": round(self.weak_sector, 3),
        }


@dataclass(frozen=True)
class GlobalMatchResult:
    status: str
    candidates: Tuple[PoseCandidate, ...]
    reason: str


@dataclass(frozen=True)
class SafeMovePlan:
    can_spin: bool
    min_clearance_m: float
    can_advance: bool
    best_angle_rad: float
    best_clearance_m: float


@dataclass(frozen=True)
class LikelihoodMap:
    width: int
    height: int
    resolution: float
    origin_x: float
    origin_y: float
    likelihood: np.ndarray  # shape (height, width), float32 in [0, 1]
    free_cells: np.ndarray  # shape (N, 2), int32 columns (cx, cy)


def normalize_angle(angle: float) -> float:
    return math.atan2(math.sin(angle), math.cos(angle))


def _wall_distance_cells(data: Sequence[int], width: int, height: int, max_cells: int) -> np.ndarray:
    """Compute bounded 8-connected chamfer distance (in cells) to nearest wall."""
    inf_val = float(max_cells + 2)
    dist = np.full((height, width), inf_val, dtype=np.float32)
    queue: deque[Tuple[int, int]] = deque()
    for idx, val in enumerate(data):
        if val >= OCCUPIED:
            cx, cy = idx % width, idx // width
            dist[cy, cx] = 0.0
            queue.append((cx, cy))
    neighbors = ((-1, 0, 1.0), (1, 0, 1.0), (0, -1, 1.0), (0, 1, 1.0),
                 (-1, -1, 1.414), (1, -1, 1.414), (-1, 1, 1.414), (1, 1, 1.414))
    while queue:
        cx, cy = queue.popleft()
        cur = float(dist[cy, cx])
        if cur >= max_cells:
            continue
        for dx, dy, step in neighbors:
            nx, ny = cx + dx, cy + dy
            nxt = cur + step
            if 0 <= nx < width and 0 <= ny < height and nxt < dist[ny, nx]:
                dist[ny, nx] = nxt
                queue.append((nx, ny))
    return dist


def build_likelihood_map(
    data: Sequence[int],
    width: int,
    height: int,
    resolution: float,
    origin_x: float,
    origin_y: float,
    sigma_m: float = 0.15,
    max_dist_m: float = 0.45,
    clearance_m: float = 0.22,
    coarse_step_m: float = 0.25,
) -> LikelihoodMap:
    """Precompute wall likelihood grid and coarse free-space search cells."""
    max_cells = max(2, int(math.ceil(max(max_dist_m, clearance_m) / resolution)))
    dist_m = _wall_distance_cells(data, width, height, max_cells) * float(resolution)
    likelihood = np.where(
        dist_m <= max_dist_m,
        np.exp(-0.5 * (dist_m / max(sigma_m, 1e-3)) ** 2),
        0.0,
    ).astype(np.float32)

    occ = np.asarray(data, dtype=np.int16).reshape((height, width))
    stride = max(1, int(round(coarse_step_m / resolution)))
    ys, xs = np.mgrid[0:height:stride, 0:width:stride]
    free_mask = (occ[ys, xs] >= 0) & (occ[ys, xs] <= FREE_MAX) & (dist_m[ys, xs] >= clearance_m)
    free_cells = np.column_stack((xs[free_mask], ys[free_mask])).astype(np.int32)
    return LikelihoodMap(width, height, float(resolution), float(origin_x), float(origin_y),
                         likelihood, free_cells)


def extract_scan_beams(
    ranges: Sequence[float],
    angle_min: float,
    angle_increment: float,
    range_min: float,
    range_max: float,
    max_beams: int = 72,
    min_beams: int = 24,
) -> Optional[Tuple[np.ndarray, np.ndarray]]:
    """Filter valid finite scan beams and uniformly subsample up to max_beams."""
    valid = [k for k, r in enumerate(ranges) if math.isfinite(r) and range_min < r < range_max]
    if len(valid) < min_beams:
        return None
    step = max(1, len(valid) // max_beams)
    picked = valid[::step][:max_beams]
    angles = np.array([angle_min + k * angle_increment for k in picked], dtype=np.float32)
    dists = np.array([ranges[k] for k in picked], dtype=np.float32)
    return angles, dists


def _score_pose_batch(
    cells_xy: np.ndarray,
    dx_cells: np.ndarray,
    dy_cells: np.ndarray,
    lmap: LikelihoodMap,
) -> np.ndarray:
    """Score a batch of (cx, cy) poses against a single rotated scan beam set."""
    nx = cells_xy[:, 0:1] + dx_cells[None, :]
    ny = cells_xy[:, 1:2] + dy_cells[None, :]
    inside = (nx >= 0) & (nx < lmap.width) & (ny >= 0) & (ny < lmap.height)
    safe_nx = np.where(inside, nx, 0)
    safe_ny = np.where(inside, ny, 0)
    vals = np.where(inside, lmap.likelihood[safe_ny, safe_nx], 0.0)
    return vals.mean(axis=1)


def _coarse_search(
    beam_angles: np.ndarray,
    beam_dists: np.ndarray,
    lmap: LikelihoodMap,
    yaw_steps: int = 36,
    keep_per_yaw: int = 8,
) -> List[Tuple[float, float, float, float]]:
    """Return top coarse poses as (coarse_score, x, y, yaw) across the full map."""
    if lmap.free_cells.shape[0] == 0:
        return []
    hits: List[Tuple[float, float, float, float]] = []
    res = lmap.resolution
    k_keep = min(keep_per_yaw, lmap.free_cells.shape[0])
    for i in range(yaw_steps):
        yaw = -math.pi + (2.0 * math.pi * i / yaw_steps)
        world_ang = beam_angles + yaw
        dx = np.rint((beam_dists * np.cos(world_ang)) / res).astype(np.int32)
        dy = np.rint((beam_dists * np.sin(world_ang)) / res).astype(np.int32)
        scores = _score_pose_batch(lmap.free_cells, dx, dy, lmap)
        top_idx = np.argpartition(scores, -k_keep)[-k_keep:]
        for idx in top_idx:
            cx, cy = int(lmap.free_cells[idx, 0]), int(lmap.free_cells[idx, 1])
            wx = lmap.origin_x + (cx + 0.5) * res
            wy = lmap.origin_y + (cy + 0.5) * res
            hits.append((float(scores[idx]), wx, wy, yaw))
    hits.sort(key=lambda item: item[0], reverse=True)
    return hits


def _nms_peaks(
    ranked: Sequence[Tuple[float, float, float, float]],
    max_peaks: int = 5,
    min_dist_m: float = 0.50,
    min_yaw_rad: float = math.radians(30.0),
) -> List[Tuple[float, float, float, float]]:
    """Keep spatially or angularly distinct top peaks."""
    kept: List[Tuple[float, float, float, float]] = []
    for item in ranked:
        _, x, y, yaw = item
        duplicate = any(
            math.hypot(x - kx, y - ky) < min_dist_m and abs(normalize_angle(yaw - kyaw)) < min_yaw_rad
            for _, kx, ky, kyaw in kept
        )
        if not duplicate:
            kept.append(item)
            if len(kept) >= max_peaks:
                break
    return kept


def _refine_peak(
    peak: Tuple[float, float, float, float],
    beam_angles: np.ndarray,
    beam_dists: np.ndarray,
    lmap: LikelihoodMap,
    xy_radius_m: float = 0.20,
    xy_step_m: float = 0.05,
    yaw_radius_rad: float = math.radians(10.0),
    yaw_step_rad: float = math.radians(2.5),
) -> Tuple[float, float, float, float]:
    """Local fine grid search around one coarse peak using likelihood map."""
    _, px, py, pyaw = peak
    res = lmap.resolution
    offsets = np.arange(-xy_radius_m, xy_radius_m + 1e-6, xy_step_m, dtype=np.float32)
    gx, gy = np.meshgrid(px + offsets, py + offsets)
    wx_arr = gx.ravel()
    wy_arr = gy.ravel()
    cells = np.column_stack((
        np.floor((wx_arr - lmap.origin_x) / res).astype(np.int32),
        np.floor((wy_arr - lmap.origin_y) / res).astype(np.int32),
    ))
    valid_c = (cells[:, 0] >= 0) & (cells[:, 0] < lmap.width) & (cells[:, 1] >= 0) & (cells[:, 1] < lmap.height)
    if not np.any(valid_c):
        return peak
    cells, wx_arr, wy_arr = cells[valid_c], wx_arr[valid_c], wy_arr[valid_c]

    best = peak
    yaw_offsets = np.arange(-yaw_radius_rad, yaw_radius_rad + 1e-6, yaw_step_rad, dtype=np.float32)
    for dyaw in yaw_offsets:
        yaw = normalize_angle(pyaw + float(dyaw))
        world_ang = beam_angles + yaw
        dx = np.rint((beam_dists * np.cos(world_ang)) / res).astype(np.int32)
        dy = np.rint((beam_dists * np.sin(world_ang)) / res).astype(np.int32)
        scores = _score_pose_batch(cells, dx, dy, lmap)
        idx = int(np.argmax(scores))
        if float(scores[idx]) > best[0]:
            best = (float(scores[idx]), float(wx_arr[idx]), float(wy_arr[idx]), yaw)
    return best


def _dedupe_candidates(
    candidates: Sequence[PoseCandidate],
    min_dist_m: float = 0.45,
    min_yaw_rad: float = math.radians(25.0),
) -> List[PoseCandidate]:
    ordered = sorted(candidates, key=lambda c: (c.score, c.weak_sector, c.coarse_score), reverse=True)
    kept: List[PoseCandidate] = []
    for cand in ordered:
        dup = any(
            math.hypot(cand.x - k.x, cand.y - k.y) < min_dist_m
            and abs(normalize_angle(cand.yaw - k.yaw)) < min_yaw_rad
            for k in kept
        )
        if not dup:
            kept.append(cand)
    return kept


def _classify_candidates(
    candidates: Sequence[PoseCandidate],
    min_score: float,
    min_sector: float,
    ambiguity_margin: float,
) -> GlobalMatchResult:
    valid = [c for c in candidates if c.score >= min_score and c.weak_sector >= min_sector]
    if not valid:
        best_pct = f"{candidates[0].score:.0%}" if candidates else "0%"
        return GlobalMatchResult(
            MATCH_NOT_FOUND,
            tuple(candidates[:3]),
            f"Khong tim thay vi tri khop ban do (cao nhat chi dat {best_pct}).",
        )
    if len(valid) == 1 or (valid[0].score - valid[1].score) >= ambiguity_margin:
        top = valid[0]
        return GlobalMatchResult(
            MATCH_UNIQUE,
            tuple(valid[:3]),
            f"Tim thay vi tri khop duy nhat ({top.score:.0%}) tai ({top.x:.2f}, {top.y:.2f}).",
        )
    return GlobalMatchResult(
        MATCH_AMBIGUOUS,
        tuple(valid[:3]),
        f"Co {len(valid[:3])} vi tri doi xung ngang diem ({valid[0].score:.0%} vs {valid[1].score:.0%}).",
    )


def global_scan_localize(
    ranges: Sequence[float],
    angle_min: float,
    angle_increment: float,
    range_min: float,
    range_max: float,
    lmap: LikelihoodMap,
    mask: bytearray,
    grid: Grid,
    min_score: float = 0.58,
    min_sector: float = 0.25,
    ambiguity_margin: float = 0.08,
    max_peaks: int = 5,
) -> GlobalMatchResult:
    """Coarse-to-fine global scan matching against the full static map."""
    beams = extract_scan_beams(ranges, angle_min, angle_increment, range_min, range_max)
    if beams is None:
        return GlobalMatchResult(MATCH_NOT_FOUND, (), "Khong du tia LiDAR hop le de quet toan ban do.")
    beam_angles, beam_dists = beams
    ranked = _coarse_search(beam_angles, beam_dists, lmap)
    if not ranked:
        return GlobalMatchResult(MATCH_NOT_FOUND, (), "Ban do khong co o trong an toan de tim vi tri.")
    peaks = _nms_peaks(ranked, max_peaks=max_peaks)

    verified: List[PoseCandidate] = []
    for peak in peaks:
        c_score, fx, fy, fyaw = _refine_peak(peak, beam_angles, beam_dists, lmap)
        match = scan_match(ranges, angle_min, angle_increment, range_min, range_max,
                           (fx, fy, fyaw), mask, grid)
        if match is not None:
            verified.append(PoseCandidate(fx, fy, fyaw, match.score, match.weak_sector, c_score))
    deduped = _dedupe_candidates(verified)
    return _classify_candidates(deduped, min_score, min_sector, ambiguity_margin)


def pick_safe_move_direction(
    ranges: Sequence[float],
    angle_min: float,
    angle_increment: float,
    range_min: float,
    range_max: float,
    spin_clearance_m: float = 0.35,
    forward_clearance_m: float = 0.85,
    cone_half_rad: float = math.radians(25.0),
) -> SafeMovePlan:
    """Determine if robot can safely spin in place and pick clearest advance heading."""
    beams = extract_scan_beams(ranges, angle_min, angle_increment, range_min, range_max, max_beams=180)
    if beams is None:
        return SafeMovePlan(False, 0.0, False, 0.0, 0.0)
    angles, dists = beams
    min_clear = float(np.min(dists))
    can_spin = min_clear >= spin_clearance_m

    best_angle = 0.0
    best_clear = 0.0
    for i in range(24):
        heading = -math.pi + (2.0 * math.pi * i / 24)
        diff = np.abs(np.arctan2(np.sin(angles - heading), np.cos(angles - heading)))
        in_cone = dists[diff <= cone_half_rad]
        if in_cone.size < 3:
            continue
        cone_clear = float(np.min(in_cone))
        if cone_clear > best_clear:
            best_clear = cone_clear
            best_angle = normalize_angle(heading)
    return SafeMovePlan(can_spin, min_clear, can_spin and best_clear >= forward_clearance_m,
                        best_angle, best_clear)


def compute_odom_delta(
    start_pose: Tuple[float, float, float],
    end_pose: Tuple[float, float, float],
) -> Tuple[float, float, float]:
    """Relative motion (dx_local, dy_local, dyaw) expressed in start_pose frame."""
    sx, sy, syaw = start_pose
    ex, ey, eyaw = end_pose
    dx_w, dy_w = ex - sx, ey - sy
    c, s = math.cos(-syaw), math.sin(-syaw)
    return c * dx_w - s * dy_w, s * dx_w + c * dy_w, normalize_angle(eyaw - syaw)


def apply_odom_delta(
    candidate: PoseCandidate,
    delta: Tuple[float, float, float],
) -> Tuple[float, float, float]:
    """Propagate a map-frame candidate pose forward by a local-frame odom delta."""
    dx_l, dy_l, dyaw = delta
    c, s = math.cos(candidate.yaw), math.sin(candidate.yaw)
    return (
        candidate.x + c * dx_l - s * dy_l,
        candidate.y + s * dx_l + c * dy_l,
        normalize_angle(candidate.yaw + dyaw),
    )


def disambiguate_candidates(
    candidates: Sequence[PoseCandidate],
    delta_odom: Tuple[float, float, float],
    ranges: Sequence[float],
    angle_min: float,
    angle_increment: float,
    range_min: float,
    range_max: float,
    lmap: LikelihoodMap,
    mask: bytearray,
    grid: Grid,
    min_score: float = 0.55,
    min_sector: float = 0.25,
    ambiguity_margin: float = 0.08,
) -> GlobalMatchResult:
    """Propagate ambiguous candidates by odom delta and re-score with fresh LiDAR."""
    beams = extract_scan_beams(ranges, angle_min, angle_increment, range_min, range_max)
    if beams is None or not candidates:
        return GlobalMatchResult(MATCH_NOT_FOUND, (), "Khong du du lieu de phan biet vi tri doi xung.")
    beam_angles, beam_dists = beams
    updated: List[PoseCandidate] = []
    for cand in candidates:
        px, py, pyaw = apply_odom_delta(cand, delta_odom)
        c_score, fx, fy, fyaw = _refine_peak(
            (0.0, px, py, pyaw), beam_angles, beam_dists, lmap,
            xy_radius_m=0.10, xy_step_m=0.05,
            yaw_radius_rad=math.radians(8.0), yaw_step_rad=math.radians(2.0),
        )
        match = scan_match(ranges, angle_min, angle_increment, range_min, range_max,
                           (fx, fy, fyaw), mask, grid)
        if match is not None:
            updated.append(PoseCandidate(fx, fy, fyaw, match.score, match.weak_sector, c_score))
    deduped = _dedupe_candidates(updated)
    return _classify_candidates(deduped, min_score, min_sector, ambiguity_margin)
