"""Compact delta-frame builder for Pi 5 -> ROS 2 WebSocket sensor telemetry.

RPLiDAR A1M8 produces ~7-8 scans/sec while the WebSocket loop polls at 25 Hz.
Packing points to [angle_deg, dist_m, quality] and omitting unchanged scans cuts
weak-Wi-Fi bandwidth from ~2.0 Mbps down to ~150 Kbps (>10x reduction).
"""

from __future__ import annotations

import json
from typing import Any, Optional

HEARTBEAT_INTERVAL_SEC = 0.4


def pack_scan_points(scan_points: list[dict[str, Any]]) -> list[list[Any]]:
    """Compress verbose LiDAR point dicts into compact [angle_1dp, dist_3dp, quality_int] triples."""
    packed: list[list[Any]] = []
    for pt in scan_points:
        if isinstance(pt, dict):
            angle = pt.get("angle", 0.0)
            dist = pt.get("distance", 0.0)
            quality = pt.get("quality", 0)
        elif isinstance(pt, (list, tuple)) and len(pt) >= 2:
            angle, dist = pt[0], pt[1]
            quality = pt[2] if len(pt) >= 3 else 0
        else:
            continue
        if dist is None or dist <= 0.0:
            continue
        packed.append([round(float(angle), 1), round(float(dist), 3), int(quality or 0)])
    return packed


def unpack_scan_points(payload: dict[str, Any]) -> list[dict[str, Any]]:
    """Decode compact scan_packed triples back to standard dicts (with legacy scan_points fallback)."""
    packed = payload.get("scan_packed")
    if isinstance(packed, list) and packed:
        return [
            {
                "angle": float(item[0]),
                "distance": float(item[1]),
                "quality": int(item[2]) if len(item) >= 3 else 0,
            }
            for item in packed
            if isinstance(item, (list, tuple)) and len(item) >= 2
        ]
    legacy = payload.get("scan_points")
    return legacy if isinstance(legacy, list) else []


def build_ros2_sensor_frame(
    *,
    scan_id: Optional[float],
    scan_points: list[dict[str, Any]],
    encoder_sequence: Optional[int],
    encoder_received_at: Optional[float],
    encoders: dict[str, Any],
    yaw_rate_dps: float,
    imu_available: bool,
    scan_age_sec: Optional[float],
    encoder_age_sec: Optional[float],
    last_sent_scan_id: Optional[float],
    last_sent_encoder_seq: Optional[int],
    elapsed_since_last_send_sec: float,
) -> tuple[Optional[str], Optional[float], Optional[int]]:
    """Return (compact_json_or_none, updated_scan_id, updated_encoder_seq)."""
    scan_changed = bool(scan_points) and (scan_id is None or scan_id != last_sent_scan_id)
    encoder_changed = encoder_sequence is not None and encoder_sequence != last_sent_encoder_seq
    heartbeat_due = elapsed_since_last_send_sec >= HEARTBEAT_INTERVAL_SEC

    if not scan_changed and not encoder_changed and not heartbeat_due:
        return None, last_sent_scan_id, last_sent_encoder_seq

    payload: dict[str, Any] = {
        "type": "ros2_sensor_frame",
        "scan_id": scan_id,
        "scan_packed": pack_scan_points(scan_points) if scan_changed else [],
        "encoder_sequence": encoder_sequence,
        "encoder_received_at": encoder_received_at,
        "encoders": encoders,
        "yaw_rate_dps": round(float(yaw_rate_dps), 3),
        "imu_available": imu_available,
        "scan_age_sec": round(float(scan_age_sec), 4) if scan_age_sec is not None else None,
        "encoder_age_sec": round(float(encoder_age_sec), 4) if encoder_age_sec is not None else None,
    }
    next_scan_id = scan_id if scan_changed else last_sent_scan_id
    next_enc_seq = encoder_sequence if encoder_changed else last_sent_encoder_seq
    return json.dumps(payload, separators=(",", ":")), next_scan_id, next_enc_seq
