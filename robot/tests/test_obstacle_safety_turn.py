"""Unit tests for 360-degree LiDAR turn clearance vs 1D sonar side thresholds."""

import sys
import time
from pathlib import Path
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from obstacle_safety import ObstacleSafetyController


class FakeSnapshot:
    def __init__(self, seq, distances, received_at=None):
        self.port = "/dev/ttyUSB1"
        self.sequence = seq
        self.distances = dict(distances)
        self.received_at = time.monotonic() if received_at is None else received_at

    def distance(self, name):
        return self.distances.get(name)

    def age_seconds(self, now=None):
        current = time.monotonic() if now is None else now
        return current - self.received_at


class FakeReader:
    def __init__(self, snapshot):
        self.snapshot = snapshot

    def latest(self):
        return self.snapshot


def _make_safety(reader, lidar_state):
    motor = Mock(motion="stop", speed=40)
    return ObstacleSafetyController(
        motor=motor,
        sensor_reader=reader,
        thresholds_cm={"forward": 15, "backward": 15, "left": 15, "right": 15},
        turn_clearance_cm=6.0,
        allowed_null_packets=4,
        invalid_grace=0.6,
        stale_timeout=0.8,
        lidar_clearances=lambda: lidar_state,
        lidar_turn_clearance_cm=2.0,
        turn_check_opposite_side=False,
        resume_margin_cm=2.0,
        resume_valid_packets=2,
    )


def test_in_place_turn_allows_when_lidar_turn_circle_is_clear_despite_diagonal_wall_and_null_sonar():
    lidar = {"front": 168.0, "rear": 17.0, "left": 54.0, "right": 8.0, "turn": 5.0}
    reader = FakeReader(FakeSnapshot(1, {"front": 170.0, "rear": 99.0, "left": 85.0, "right": None}))
    safety = _make_safety(reader, lidar)

    # Diagonal point (|x|~16cm, y~-17cm) has 1D side gap 8cm <= 15cm,
    # but 2D corner sweep clearance is 5cm > 2cm: turn in place must succeed.
    for seq in range(1, 8):
        reader.snapshot = FakeSnapshot(seq, {"front": 170.0, "rear": 99.0, "left": 85.0, "right": None})
        assert safety.drive(40, -40) is True


def test_in_place_turn_blocks_when_lidar_turn_circle_encroached_and_keeps_root_reason():
    lidar = {"front": 100.0, "rear": 50.0, "left": 50.0, "right": 8.0, "turn": 1.2}
    reader = FakeReader(FakeSnapshot(1, {"front": 100.0, "rear": 50.0, "left": 50.0, "right": None}))
    safety = _make_safety(reader, lidar)

    assert safety.drive(40, -40) is False
    first_reason = safety.status()["block"]["reason"]
    assert "góc xe quét khi xoay chỉ còn 1.2cm <= 2.0cm" in first_reason

    # Repeated Nav2 tick while latched must still expose the underlying LiDAR cause.
    reader.snapshot = FakeSnapshot(2, {"front": 100.0, "rear": 50.0, "left": 50.0, "right": None})
    assert safety.drive(40, -40) is False
    latched_reason = safety.status()["block"]["reason"]
    assert "góc xe quét khi xoay chỉ còn 1.2cm <= 2.0cm" in latched_reason
    assert "khóa an toàn" in latched_reason

    # Once corner sweep clears > 2.0 + 2.0 = 4.0cm for 2 consecutive packets, turn unlocks.
    lidar["turn"] = 5.0
    reader.snapshot = FakeSnapshot(3, {"front": 100.0, "rear": 50.0, "left": 50.0, "right": None})
    safety.update()
    reader.snapshot = FakeSnapshot(4, {"front": 100.0, "rear": 50.0, "left": 50.0, "right": None})
    assert safety.drive(40, -40) is True


def test_in_place_turn_still_blocks_low_obstacle_detected_by_side_sonar():
    lidar = {"front": 100.0, "rear": 50.0, "left": 50.0, "right": 40.0, "turn": 25.0}
    reader = FakeReader(FakeSnapshot(1, {"front": 100.0, "rear": 50.0, "left": 50.0, "right": 11.0}))
    safety = _make_safety(reader, lidar)

    assert safety.drive(40, -40) is False
    assert "right=11.0cm (sonar) <= 15.0cm" in safety.status()["block"]["reason"]


def test_straight_translation_still_enforces_1d_lidar_corridor_threshold():
    lidar = {"front": 10.0, "rear": 50.0, "left": 50.0, "right": 8.0, "turn": 25.0}
    reader = FakeReader(FakeSnapshot(1, {"front": 120.0, "rear": 50.0, "left": 50.0, "right": 50.0}))
    safety = _make_safety(reader, lidar)

    assert safety.drive(35, 35) is False
    assert "front=10.0cm (LiDAR) <= 15.0cm" in safety.status()["block"]["reason"]
