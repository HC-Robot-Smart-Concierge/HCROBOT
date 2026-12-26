"""Run actual encoder integration methods without ROS, serial, or motor access."""
import ast
import math
from pathlib import Path
import sys
import threading
import time
from types import SimpleNamespace as NS
from unittest.mock import Mock

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'ros2_configs'))
from diff_drive import NavigationTurnGuard
from encoder_guard import PARTNER, EncoderSampleGuard, side_tick_deltas
from lidar_odometry import LidarScanOdometry
from localization_support import has_fresh_encoder_sample

WHEEL_CIRCUMFERENCE = math.pi * .065


def test_mapping_keeps_turns_in_place_and_covers_measured_yaw_error():
    path = ROOT / 'ros2_configs/slam_toolbox_params.yaml'
    params = yaml.safe_load(path.read_text(encoding='utf-8'))['slam_toolbox']['ros__parameters']
    # In the Jazzy replay, ten 10-degree turns otherwise produced only the initial scan.
    assert params['check_min_dist_and_heading_precisely'] is True
    assert 0 < params['minimum_travel_heading'] <= math.radians(10)

    # Dec 24, scans 5 -> 6: odometry turned 112.8 degrees, aligned walls turned 169.
    offset = params['coarse_search_angle_offset']
    assert offset >= math.radians(169.0 - 112.8)
    # Include zero correction on the coarse grid for well-aligned scans.
    steps = offset / params['coarse_angle_resolution']
    assert steps == pytest.approx(round(steps))


def test_offline_encoder_placeholder_does_not_take_priority_over_lidar():
    encoders = {motor: {'ticks': 0} for motor in PARTNER}
    frame = {'encoders': encoders, 'encoder_sequence': None, 'encoder_received_at': None}
    assert not has_fresh_encoder_sample(frame)
    assert not has_fresh_encoder_sample(dict(frame, encoder_sequence=5, encoder_age_sec=1))
    assert has_fresh_encoder_sample(dict(frame, encoder_sequence=5, encoder_age_sec=0.1))
    assert has_fresh_encoder_sample({'encoders': encoders})


def test_lidar_scan_matching_tracks_motion_without_a_drive_command():
    landmarks = [(1 + i * 0.07, 1 + i * 0.08) for i in range(32)]

    def scan(x):
        return [(math.degrees(math.atan2(py, px - x)), math.hypot(px - x, py))
                for px, py in landmarks]

    odom = LidarScanOdometry()
    odom.estimate(scan(0), dt=0.14)
    assert odom.estimate(scan(0), dt=0.14)[:3] == (0, 0, 0)
    dx, _, _, _ = odom.estimate(scan(0.08), dt=0.14)
    assert dx == pytest.approx(0.08, abs=0.02)


def method(path, class_name, name):
    tree = ast.parse(path.read_text(encoding='utf-8'))
    cls = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == class_name)
    fn = next(n for n in cls.body if isinstance(n, ast.FunctionDef) and n.name == name)
    env = {'math': math, 'time': time, 'Dict': dict, 'Any': object,
           'PARTNER': PARTNER, 'side_tick_deltas': side_tick_deltas}
    exec(compile(ast.Module(body=[fn], type_ignores=[]), str(path), 'exec'), env)
    return env[name]


def bridge():
    node = NS(last_encoder_sample_id=None, encoder_packets=0,
              last_encoder_publish_time=time.monotonic() + 100,
              encoder_signs=dict.fromkeys(('m1', 'm2', 'm3', 'm4'), 1),
              gyro_sign=1, imu_seen=False, desired_motion='forward', nav_turn_guard=None,
              _pose_lock=threading.RLock(), has_prev_encoder_ticks=False,
              encoder_guard=EncoderSampleGuard(), encoder_fault_cancelled=False,
              encoder_motion_detected=False, wheel_radius=.0325, encoder_cpr=330,
              yaw_track=.17,
              gyro_bias_dps=0, gyro_bias_alpha=.02, gyro_deadband_dps=.3,
              predicted_distance_since_encoder=0, predicted_yaw_since_encoder=0,
              current_pose={'x': 0, 'y': 0, 'yaw': 0}, scan_max_turn_dps=15,
              _freeze_invalid_encoder=Mock())
    callback = method(ROOT / 'ros2_configs/lidar_ws_to_ros2.py',
                      'LidarWsToRos2Bridge', 'update_from_encoder_telemetry')
    return node, callback


def test_one_wheel_revolution_moves_exactly_one_circumference():
    node, callback = bridge()
    ticks = 330
    for i in range(41):
        enc = {wheel: {'ticks': ticks * i / 40} for wheel in node.encoder_signs}
        callback(node, enc, sample_id=i, imu_available=True, sample_time=10 + i * .1)
    assert node.current_pose['x'] == pytest.approx(WHEEL_CIRCUMFERENCE)
    assert node.current_pose['y'] == 0
    assert node.measured_vx == pytest.approx(WHEEL_CIRCUMFERENCE / 4)
    node._freeze_invalid_encoder.assert_not_called()


def test_forward_then_reverse_returns_to_start():
    node, callback = bridge()
    sequence = list(range(21)) + list(range(19, -1, -1))
    for i, step in enumerate(sequence):
        enc = {wheel: {'ticks': 20 * step} for wheel in node.encoder_signs}
        callback(node, enc, sample_id=i, imu_available=True, sample_time=10 + i * .1)
    assert node.current_pose['x'] == pytest.approx(0, abs=1e-12)
    assert node.measured_vx < 0
    node._freeze_invalid_encoder.assert_not_called()


def test_gyro_angle_is_integrated_once():
    node, callback = bridge()
    enc = {wheel: {'ticks': 0} for wheel in node.encoder_signs}
    callback(node, enc, sample_id=0, imu_available=True, sample_time=10)
    callback(node, enc, yaw_rate_dps=10, sample_id=1, imu_available=True, sample_time=10.1)
    assert node.current_pose['yaw'] == pytest.approx(1)
    assert node.current_pose['x'] == 0


def test_rotation_after_stop_must_not_be_learned_as_gyro_bias():
    node, callback = bridge()
    node.desired_motion = 'stop'
    node.nav_turn_guard = NavigationTurnGuard(.70, stopped_at=time.monotonic())
    enc = {wheel: {'ticks': 0} for wheel in node.encoder_signs}
    callback(node, enc, sample_id=0, imu_available=True, sample_time=10)
    callback(node, enc, yaw_rate_dps=-80, sample_id=1, imu_available=True, sample_time=10.1, sample_age_sec=.02)
    assert node.still_gyro_at == 0
    assert node.current_pose['yaw'] == pytest.approx(-8)
    assert node.gyro_bias_dps == 0
    callback(node, enc, yaw_rate_dps=.5, sample_id=2, imu_available=True, sample_time=10.2, sample_age_sec=.02)
    assert node.still_gyro_at > 0
    assert node.gyro_bias_dps == pytest.approx(.01)
    assert node.current_pose['yaw'] == pytest.approx(-8)
    callback(node, enc, yaw_rate_dps=None, sample_id=3, imu_available=False, sample_time=10.3)
    assert node.still_gyro_at == 0
    callback(node, enc, yaw_rate_dps=0., sample_id=4, imu_available=True, sample_time=10.4, sample_age_sec=.4)
    assert node.still_gyro_at == 0


def test_encoder_speed_guard_rejects_impossible_distance():
    node, callback = bridge()
    for i, ticks in enumerate((0, 200)):
        enc = {wheel: {'ticks': ticks} for wheel in node.encoder_signs}
        callback(node, enc, sample_id=i, imu_available=True, sample_time=10 + .1 * i)
    # 200 ticks in .1 seconds exceeds the 1 m/s guard at this wheel size/CPR.
    node._freeze_invalid_encoder.assert_called_once()
    assert 'IMPOSSIBLE_SPEED' in node.encoder_guard.fault


def test_pi_and_ros_apply_same_distance_conversion():
    pi = NS(_prev_left_ticks=None, _prev_right_ticks=None,
            _encoder_cpr=330, _wheel_radius=.0325,
            _wheel_sep=.17, robot_x=0, robot_y=0, robot_yaw=0,
            _encoder_side_ticks=lambda enc: (enc['ticks'], enc['ticks']))
    callback = method(ROOT / 'scripts/lidar_service.py', 'RPLidarSLAMCore', '_apply_encoder_odometry')
    ticks = 330
    for i in range(41):
        callback(pi, {'ticks': ticks * i / 40}, .1, update_yaw=False)
    assert pi.robot_x == pytest.approx(WHEEL_CIRCUMFERENCE)
    assert pi.robot_y == 0
