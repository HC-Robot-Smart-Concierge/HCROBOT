import ast
import json
import math
import os
from pathlib import Path
import sys
import time
from contextlib import nullcontext
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

CONFIG = Path(__file__).resolve().parents[1] / 'ros2_configs'
sys.path.insert(0, str(CONFIG))
from encoder_guard import EncoderSampleGuard
from diff_drive import NavigationTurnGuard, StraightDriveConfig, twist_to_straight_command
from speed_zone_logic import limit_wheel_pwm, speed_mask_limit_at

SIGNS = dict.fromkeys(('m1', 'm2', 'm3', 'm4'), 1)


def counts(a=0, b=0, c=0, d=0):
    return dict(zip(SIGNS, (a, b, c, d)))


def check(guard, current, previous=None):
    return guard.check(current, previous or counts(), SIGNS, .1, .033, 330)


def test_stationary_and_real_forward_reverse_spin_remain_valid():
    for ticks in [counts(), counts(10, 10, 10, 10), counts(-10, -10, -10, -10), counts(-10, -10, 10, 10)]:
        guard = EncoderSampleGuard()
        assert check(guard, ticks)
        assert guard.valid


def test_reproduces_m1_noise_seen_on_parked_robot():
    guard = EncoderSampleGuard()
    assert not check(guard, counts(-400, 0, 0, 0))
    assert 'M1' in guard.fault
    assert not guard.valid


def test_same_side_disagreement_and_missing_channels_are_not_averaged():
    guard = EncoderSampleGuard()
    assert not check(guard, counts(100, 0, 0, 0))
    assert 'DISAGREEMENT' in guard.fault
    assert 'M1=+0.63' in guard.fault
    assert 'M2=+0.00' in guard.fault
    assert not check(guard, {'m1': 0})
    assert not check(guard, counts(math.nan))


def test_fault_requires_five_clean_samples_and_rebases_current_ticks():
    guard = EncoderSampleGuard()
    check(guard, counts(-400))
    for _ in range(4):
        assert not check(guard, counts(-400), counts(-400))
    assert check(guard, counts(-400), counts(-400))
    assert guard.valid


def bridge_method(name, **environment):
    tree = ast.parse((CONFIG / 'lidar_ws_to_ros2.py').read_text(encoding='utf-8'))
    cls = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == 'LidarWsToRos2Bridge')
    method = next(n for n in cls.body if isinstance(n, ast.FunctionDef) and n.name == name)
    env = {'time': time, 'math': math, 'os': os, 'Twist': object, **environment}
    exec(compile(ast.Module(body=[method], type_ignores=[]), 'bridge', 'exec'), env)
    return env[name]


@pytest.mark.parametrize('direction', [1, -1])
def test_speed_zone_respects_pwm_floor_and_limit(direction):
    assert limit_wheel_pwm(43 * direction, 43 * direction, .14, .0035, 35) == (40 * direction,) * 2
    assert limit_wheel_pwm(43 * direction, 43 * direction, .12, .0035, 35) == (35 * direction,) * 2
    assert limit_wheel_pwm(43 * direction, 43 * direction, .10, .0035, 35) == (0, 0)
    assert limit_wheel_pwm(35 * direction, 43 * direction, .12, .0035, 35) == (0, 0)


def test_bridge_limits_turns_and_recovers_when_leaving_the_speed_zone():
    node = SimpleNamespace(cmd_vel_mode='straight', last_cmd_time=0, current_vx=0, current_wz=0,
                           straight_cfg=StraightDriveConfig(mps_per_pct=.0035, min_pwm=35, max_pwm=43),
                           zone_speed_limit=None, nav2_speed_limit=None, speed_mask=None,
                           _pose_lock=nullcontext(),
                           has_prev_encoder_ticks=True, encoder_guard=SimpleNamespace(valid=True),
                           last_encoder_time=time.monotonic(),
                           max_sensor_age_sec=1.5, _send_motion=Mock())
    refresh_limit = bridge_method('_refresh_zone_speed_limit')
    node._refresh_zone_speed_limit = lambda: refresh_limit(node)
    limit_pwm = bridge_method('_limit_zone_pwm', limit_wheel_pwm=limit_wheel_pwm)
    node._limit_zone_pwm = lambda *args: limit_pwm(node, *args)
    speed_limit = bridge_method('on_speed_limit')
    apply_twist = bridge_method('_apply_cmd_vel', twist_to_straight_command=twist_to_straight_command)
    twist = SimpleNamespace(linear=SimpleNamespace(x=.15), angular=SimpleNamespace(z=.08))

    speed_limit(node, SimpleNamespace(speed_limit=.12, percentage=False))
    apply_twist(node, twist)
    node._send_motion.assert_called_with('stop')
    assert node.zone_speed_blocked

    twist.angular.z = 0
    apply_twist(node, twist)
    node._send_motion.assert_called_with('drive:35:35')
    assert not node.zone_speed_blocked

    speed_limit(node, SimpleNamespace(speed_limit=0, percentage=False))
    apply_twist(node, twist)
    node._send_motion.assert_called_with('drive:43:43')


def test_bridge_uses_loaded_speed_mask_without_a_nav2_transition_message():
    ns = SimpleNamespace
    pose = ns(x=0.25, y=-0.75)
    mask = ns(header=ns(frame_id='map'), data=[13, 0, 0, 0],
              info=ns(origin=ns(position=ns(x=0.0, y=-1.0)), resolution=0.5, width=2, height=2))
    lookup = Mock(return_value=ns(transform=ns(translation=pose)))
    node = ns(cmd_vel_mode='straight', last_cmd_time=0, current_vx=0, current_wz=0,
              straight_cfg=StraightDriveConfig(mps_per_pct=.0035, min_pwm=35, max_pwm=57),
              zone_speed_limit=None, nav2_speed_limit=None, speed_mask=None,
              _pose_lock=nullcontext(),
              has_prev_encoder_ticks=True, encoder_guard=ns(valid=True),
              last_encoder_time=time.monotonic(),
              speed_zone_tf=ns(lookup_transform=lookup), max_sensor_age_sec=1.5, _send_motion=Mock())
    refresh_limit = bridge_method('_refresh_zone_speed_limit', speed_mask_limit_at=speed_mask_limit_at,
                                  Time=object, TransformException=LookupError)
    node._refresh_zone_speed_limit = lambda: refresh_limit(node)
    limit_pwm = bridge_method('_limit_zone_pwm', limit_wheel_pwm=limit_wheel_pwm)
    node._limit_zone_pwm = lambda *args: limit_pwm(node, *args)
    load_mask = bridge_method('on_speed_mask')
    apply_twist = bridge_method('_apply_cmd_vel', twist_to_straight_command=twist_to_straight_command)
    twist = ns(linear=ns(x=.20), angular=ns(z=0))

    load_mask(node, mask)
    apply_twist(node, twist)
    assert node.zone_speed_limit == .13
    node._send_motion.assert_called_with('drive:37:37')

    lookup.side_effect = LookupError
    apply_twist(node, twist)
    node._send_motion.assert_called_with('drive:37:37')
    lookup.side_effect = None

    node.last_encoder_time = time.monotonic() - node.max_sensor_age_sec - .1
    node.last_scan_time = 0
    node.allow_lidar_odom_fallback = False
    lidar_ready = bridge_method('_is_lidar_odom_ready_locked')
    node._is_lidar_odom_ready_locked = lambda now: lidar_ready(node, now)
    apply_twist(node, twist)
    node._send_motion.assert_called_with('stop')

    pose.x = 0.75
    apply_twist(node, twist)
    assert node.zone_speed_limit is None
    node._send_motion.assert_called_with('drive:57:57')

    pose.x = 0.25
    load_mask(node, ns(header=mask.header, info=mask.info, data=[0, 0, 0, 0]))
    apply_twist(node, twist)
    assert node.zone_speed_limit is None
    node._send_motion.assert_called_with('drive:57:57')


@pytest.mark.parametrize('direction', [1, -1])
def test_speed_zone_sends_continuous_pwm_with_fresh_encoder_samples(direction):
    ns = SimpleNamespace
    clock = ns(monotonic=Mock())
    node = ns(cmd_vel_mode='straight', last_cmd_time=0, current_vx=0, current_wz=0,
              straight_cfg=StraightDriveConfig(mps_per_pct=.0035, min_pwm=35, max_pwm=43),
              zone_speed_limit=.12, _refresh_zone_speed_limit=Mock(), _pose_lock=nullcontext(),
              has_prev_encoder_ticks=True, encoder_guard=ns(valid=True), max_sensor_age_sec=1.5, _send_motion=Mock())
    limit_pwm = bridge_method('_limit_zone_pwm', limit_wheel_pwm=limit_wheel_pwm)
    node._limit_zone_pwm = lambda *args: limit_pwm(node, *args)
    apply_twist = bridge_method('_apply_cmd_vel', time=clock,
                                twist_to_straight_command=twist_to_straight_command)
    twist = ns(linear=ns(x=.15 * direction), angular=ns(z=0))

    for step in range(10):
        now = 1 + step / 20
        clock.monotonic.return_value = now
        if step % 3 == 0:
            node.last_encoder_time = now
        apply_twist(node, twist)
        node._send_motion.assert_called_with(f'drive:{35 * direction}:{35 * direction}')
    assert node._send_motion.call_count == 10


def test_autonomous_turn_shortens_corrections_after_reversal_without_restarting_mid_cycle():
    node = SimpleNamespace(turn_pulse_on_sec=.25, nav_turn_pulse_on_sec=.25, turn_pulse_off_sec=.50,
                           nav_turn_pulse_off_sec=.50,
                           _turn_pulse_started=None, robot_mode='NAVIGATION',
                           manual_active_until=0)
    gate = bridge_method('_gate_turn_pulse')
    assert gate(node, 'left', 1.0) == 'left'
    assert gate(node, 'left', 1.22) == 'left'
    assert gate(node, 'stop', 1.23) == 'stop'
    assert gate(node, 'right', 1.24) == 'stop'
    assert gate(node, 'right', 1.76) == 'right'
    assert gate(node, 'right', 1.86) == 'right'
    assert gate(node, 'right', 1.90) == 'stop'
    assert gate(node, 'left', 1.98) == 'stop'
    assert gate(node, 'left', 2.52) == 'left'
    assert gate(node, 'left', 2.66) == 'stop'
    assert gate(node, 'right', 4.20) == 'right'
    assert gate(node, 'right', 4.42) == 'right'


@pytest.mark.parametrize('manual_until, stop_at, restart_at', [(0, 1.31, 1.86), (3, 1.26, 1.76)])
def test_autonomous_turn_has_its_own_pulse_length_and_pause(manual_until, stop_at, restart_at):
    node = SimpleNamespace(turn_pulse_on_sec=.25, turn_pulse_off_sec=.50,
                           nav_turn_pulse_on_sec=.30, nav_turn_pulse_off_sec=.55,
                           _turn_pulse_started=None, robot_mode='NAVIGATION',
                           manual_active_until=manual_until)
    gate = bridge_method('_gate_turn_pulse')
    assert gate(node, 'left', 1.0) == 'left'
    assert gate(node, 'left', stop_at - .02) == 'left'
    assert gate(node, 'left', stop_at) == 'stop'
    assert gate(node, 'left', restart_at - .02) == 'stop'
    assert gate(node, 'left', restart_at) == 'left'


def test_autonomous_turn_pwm_preserves_manual_speed_and_limit():
    node = SimpleNamespace(robot_mode='NAVIGATION', manual_active_until=2,
                           nav_turn_pwm=42, teleop_pwm_turn=40)
    turn_pwm = bridge_method('_turn_command_pwm')
    assert turn_pwm(node, 1) == 40
    assert turn_pwm(node, 2) == 42
    node.nav_turn_pwm = 75
    assert turn_pwm(node, 2) == 50


def test_navigation_profile_agrees_across_route_approach_drawn_path_and_bridge():
    import re
    import yaml

    launch = (CONFIG / 'start_wsl_navigation.sh').read_text(encoding='utf-8')
    def default(name):
        return float(re.search(r'HCROBOT_' + name + r':-([0-9.]+)', launch)[1])

    params = yaml.safe_load((CONFIG / 'nav2/physical_navigation_overrides.yaml').read_text(encoding='utf-8'))
    controllers = params['controller_server']['ros__parameters']
    approach, route = controllers['FollowPath'], controllers['FollowDrawnPath']
    speed = default('NAV_MAX_LINEAR_SPEED')
    assert approach['max_vel_x'] == approach['max_speed_xy'] == route['desired_linear_vel'] == speed == .15
    assert approach['rotate_to_heading_angular_vel'] == route['rotate_to_heading_angular_vel'] == .35
    assert default('NAV_TURN_PWM') == 34
    assert default('NAV_TURN_PULSE_ON_SEC') == .10
    assert default('NAV_TURN_PULSE_OFF_SEC') == .90
    assert default('LOC_LOST_SEC') == 1.5
    manual = StraightDriveConfig(mps_per_pct=default('DIFF_MPS_PER_PCT'), min_pwm=35, max_pwm=57)
    auto = manual.for_navigation(speed)
    assert auto.max_pwm == 43
    assert manual.max_pwm == 57
    assert twist_to_straight_command(.20, 0, auto) == ('drive', 43, 43)
    assert twist_to_straight_command(.02, .07, auto) == ('drive', 35, 43)
    with pytest.raises(ValueError):
        manual.for_navigation(.08)


def test_nav_turn_stops_on_measured_yaw_and_waits_for_new_sweep_and_command():
    guard = NavigationTurnGuard(.70)
    def request(motion, now, yaw, scan_start=9., command_at=10.9):
        return guard.filter_motion(motion, now=now, yaw=yaw, scan_start=scan_start,
                                   last_fast_turn=10.25, command_at=command_at)

    # 161 deg/s observed on map_cdx2. Crossing +/-180 must not be a 360 degree jump.
    assert request('left', 10., 176., command_at=10.) == 'left'
    assert request('left', 10.03, -179., command_at=10.) == 'left'
    assert request('left', 10.06, -174., command_at=10.) == 'stop'
    assert request('left', 10.09, -173.) == 'stop'
    assert request('drive:35:43', 10.5, -172., 10.3) == 'stop'
    assert request('right', 10.90, -172., 10.2) == 'stop'
    assert request('right', 10.91, -172., 10.6, command_at=10.4) == 'stop'
    assert request('right', 10.92, -172., 10.6) == 'right'
    assert request('stop', 10.93, -173., 10.6) == 'stop'
    # A good sweep after the turn can itself become stale during an outage.
    assert request('left', 13., -173., 11.2, command_at=13.) == 'stop'
    assert request('left', 13.1, -173., 12.9, command_at=13.1) == 'left'


def test_turn_cannot_skip_rest_by_switching_directly_to_drive_or_reversing():
    for next_motion in ('drive:42:39', 'right'):
        guard = NavigationTurnGuard(.70)
        def request(motion, now, scan):
            return guard.filter_motion(motion, now=now, yaw=0., scan_start=scan,
                                       last_fast_turn=0., command_at=now)
        assert request('left', 2., 1.8) == 'left'
        assert request(next_motion, 2.04, 1.8) == 'stop'
        assert request(next_motion, 2.2, 2.1) == 'stop'
        assert request(next_motion, 2.8, 2.7) == next_motion


def test_bridge_sends_stop_after_turn_and_keeps_manual_override():
    clock = SimpleNamespace(monotonic=Mock(return_value=5.))
    publish = Mock(return_value=True)
    node = SimpleNamespace(robot_mode='NAVIGATION', nav_turn_guard=NavigationTurnGuard(.70), current_pose={'yaw': 0.},
                           nav_straight_cfg=StraightDriveConfig(), _turn_command_pwm=lambda now: 38,
                           _brake_if_unlocalized=Mock(return_value=False),
                           manual_active_until=0., last_cmd_time=5., last_clean_scan_start=4.9,
                           _last_fast_turn_time=0., last_sent_motion='stop',
                           mqtt_cmd=SimpleNamespace(publish_command=publish, stop_retry_due=False))
    send = bridge_method('_send_motion', time=clock)
    send(node, 'right')
    publish.assert_called_once_with('drive:38:-38', qos=1)
    node.current_pose['yaw'] = -9.
    clock.monotonic.return_value = 5.06
    send(node, 'right')
    publish.assert_called_with('stop', qos=1)
    assert node.last_sent_motion == 'stop'
    clock.monotonic.return_value = 5.09
    send(node, 'drive:35:35')
    assert publish.call_count == 2
    node.manual_active_until = 6.
    send(node, 'left')
    publish.assert_called_with('left', speed=38, qos=1)
    assert node.mqtt_cmd.source == 'manual'


def test_drive_state_reports_last_published_motion_during_turn_rest():
    node = SimpleNamespace(current_vx=0., current_wz=.35, last_cmd_time=5.,
                           desired_motion='left', last_sent_motion='stop',
                           _last_moving_time=4., _cmd_started=5.)
    active, sent, stuck_for = bridge_method('_drive_state')(node, 5.25)
    assert active and sent == 'stop' and stuck_for == .25


def test_localization_loss_retries_failed_mqtt_stop_without_replaying_turn():
    clock = SimpleNamespace(monotonic=Mock(return_value=5.))
    publish = Mock(side_effect=[False, True])
    node = SimpleNamespace(robot_mode='NAVIGATION', manual_active_until=0., nav_localized_until=0.,
                           desired_motion='left', last_sent_motion='drive:-34:34',
                           current_vx=0., current_wz=.35, _turn_pulse_started=4.95,
                           nav_turn_guard=None, get_logger=Mock(),
                           mqtt_cmd=SimpleNamespace(publish_command=publish, stop_retry_due=False))
    for name in ('_brake_if_unlocalized', '_send_motion'):
        setattr(node, name, bridge_method(name, time=clock).__get__(node))

    assert node._brake_if_unlocalized(5.)
    publish.assert_called_once_with('stop', qos=1)
    assert node.desired_motion == 'stop' and node._turn_pulse_started is None
    assert node.last_sent_motion == 'drive:-34:34'
    clock.monotonic.return_value = 5.05
    assert node._brake_if_unlocalized(5.05)
    publish.assert_called_with('stop', qos=1)
    assert node.last_sent_motion == 'stop'
    node._send_motion('left')
    assert publish.call_count == 2


def nav_turn_bridge():
    ns = SimpleNamespace
    clock = ns(monotonic=Mock(return_value=5.0))
    publish = Mock(return_value=True)
    node = ns(robot_mode='NAVIGATION', cmd_vel_mode='straight', nav_turn_guard=NavigationTurnGuard(.9),
              current_pose={'yaw': 0.}, current_vx=0., current_wz=0., desired_motion='stop',
              manual_active_until=0., last_cmd_time=0., last_clean_scan_start=4.9,
              nav_localized_until=0., _last_fast_turn_time=0., last_sent_motion='stop', follow_path_active=False,
              straight_cfg=StraightDriveConfig(), nav_straight_cfg=StraightDriveConfig(),
              nav_turn_pwm=34, nav_turn_pulse_on_sec=.10, nav_turn_pulse_off_sec=.90,
              _turn_pulse_started=None, encoder_guard=ns(valid=True), _last_moving_time=0.,
              still_gyro_at=0., recent_turn_scans=(), turn_match=None,
              _is_autonomous_odom_ready=lambda: True, get_logger=Mock(),
              mqtt_cmd=ns(publish_command=publish, stop_retry_due=False, stop_ack_at=0.))
    for name in ('on_cmd_vel_received', 'on_localization_state', '_brake_if_unlocalized',
                 '_apply_cmd_vel', '_send_motion', '_gate_turn_pulse', '_turn_command_pwm',
                 '_release_follow_turn', 'on_follow_path_status'):
        fn = bridge_method(name, time=clock, String=object, json=json,
                           GoalStatusArray=object, GoalStatus=ns(STATUS_EXECUTING=2),
                           twist_to_straight_command=twist_to_straight_command)
        setattr(node, name, fn.__get__(node))
    twist = ns(linear=ns(x=0.), angular=ns(z=.35))
    return node, clock, publish, twist


def test_nav_turn_survives_pi_speed_reset_and_brakes_on_loss_or_stale_heartbeat():
    ns = SimpleNamespace
    node, clock, publish, twist = nav_turn_bridge()
    ok = ns(data=json.dumps(dict(state='LOCALIZED', motion_allowed=True)))
    node.on_cmd_vel_received(twist)
    publish.assert_not_called()
    node.on_localization_state(ok)
    node.on_cmd_vel_received(twist)
    publish.assert_called_once_with('drive:-34:34', qos=1)
    assert node.last_sent_motion == 'drive:-34:34'
    node.on_localization_state(ns(data='{"state":"LOCALIZED","motion_allowed":false}'))
    publish.assert_called_with('stop', qos=1)
    assert node.desired_motion == node.last_sent_motion == 'stop' and node._turn_pulse_started is None
    assert node.current_wz == 0.
    for data in ('{"state":"LOCALIZATION_LOST"}', '{"state":"LOCALIZING"}', '{}', '{'):
        node.on_localization_state(ns(data=data))
        node.on_cmd_vel_received(twist)
        node._send_motion('left')  # a delayed timer must also fail closed
    assert publish.call_count == 2
    clock.monotonic.return_value = 7.
    node.last_clean_scan_start = 6.7
    node.on_localization_state(ok)
    assert publish.call_count == 2
    node.on_cmd_vel_received(twist)
    assert publish.call_count == 3
    assert node._brake_if_unlocalized(7.76)
    publish.assert_called_with('stop', qos=1)
    node.manual_active_until = 9.
    assert not node._brake_if_unlocalized(8.)


def localization(stamp, **fields):
    data = dict(state='LOCALIZED', motion_allowed=True, matched_scan_stamp_ns=stamp,
                score=.91, weak_sector=.67, beams=170, sigma_xy=.08, sigma_yaw=.12)
    return SimpleNamespace(data=json.dumps({**data, **fields}))


def test_follow_turn_repeats_only_after_confirmed_stop_new_match_and_fresh_command():
    node, clock, publish, twist = nav_turn_bridge()
    node.nav_turn_guard.repeat_rest_sec = .5
    node.on_follow_path_status(SimpleNamespace(status_list=[SimpleNamespace(status=2)]))
    node.on_localization_state(localization(1))
    node.on_cmd_vel_received(twist)
    clock.monotonic.return_value = 5.11
    node.on_cmd_vel_received(twist)
    assert node.last_sent_motion == 'stop'
    node.recent_turn_scans = ((1, 4.9), (2, 5.18), (3, 5.32))
    node.last_clean_scan_start = 5.32
    node.still_gyro_at = 5.55
    clock.monotonic.return_value = 5.60
    node.on_localization_state(localization(3))
    node.on_cmd_vel_received(twist)
    clock.monotonic.return_value = 5.62
    node.on_cmd_vel_received(twist)  # still waiting for ACK
    node.mqtt_cmd.stop_ack_at = 5.22
    for msg in (localization(1), localization(2), localization(42), localization(3, score=.65),
                localization(3, weak_sector=.4), localization(3, sigma_xy=None),
                localization(3, sigma_yaw=.21), localization(3, beams=40)):
        node.on_localization_state(msg)
        node.on_cmd_vel_received(twist)
        assert node.last_sent_motion == 'stop'
    clock.monotonic.return_value = 5.65
    node.on_localization_state(localization(3))
    assert node._gate_turn_pulse('left', 5.65) == 'stop'  # previous command predates the match
    node.still_gyro_at = 0.
    node.on_cmd_vel_received(twist)
    node.still_gyro_at = 5.63
    node.encoder_guard.valid = False
    node.on_cmd_vel_received(twist)
    assert publish.call_count == 2
    node.encoder_guard.valid = True
    node.on_cmd_vel_received(twist)
    publish.assert_called_with('drive:-34:34', qos=1)
    assert publish.call_count == 3
    clock.monotonic.return_value = 5.76
    node.on_cmd_vel_received(twist)
    assert node.last_sent_motion == 'stop'
    node.on_follow_path_status(SimpleNamespace(status_list=[SimpleNamespace(status=4)]))
    assert not node.follow_path_active and node.turn_match is None


@pytest.mark.parametrize('direction', ['right', 'drive:34:34', 'stop'])
def test_fast_rest_cannot_release_a_reversal_drive_or_stop(direction):
    guard = NavigationTurnGuard(.9, stopped_at=5., previous_direction='left', repeat_rest_sec=.5)
    assert not guard.release_if_ready(direction, now=5.6, command_at=5.6, last_fast_turn=5.1,
                                      scan_start=5.4, matched_scan_start=5.3)
    assert guard.stopped_at == 5.


@pytest.mark.parametrize('reason', ['zero_twist', 'end_path', 'stale_match', 'moving', 'legacy_manager'])
def test_interrupted_or_uncertain_turn_keeps_normal_rest(reason):
    node, clock, publish, twist = nav_turn_bridge()
    node.nav_turn_guard.repeat_rest_sec = .5
    node.follow_path_active = True
    node.on_localization_state(localization(1))
    node.on_cmd_vel_received(twist)
    clock.monotonic.return_value = 5.11
    node.on_cmd_vel_received(twist)
    node.mqtt_cmd.stop_ack_at = 5.20
    if reason == 'zero_twist':
        twist.angular.z = 0.
        node.on_cmd_vel_received(twist)
        twist.angular.z = .35
    if reason == 'end_path':
        node.on_follow_path_status(SimpleNamespace(status_list=[]))
    node.recent_turn_scans = ((2, 5.25), (3, 5.48))
    node.last_clean_scan_start = 5.48
    node.still_gyro_at = 5.69
    node._last_moving_time = 5.5 if reason == 'moving' else 5.15
    clock.monotonic.return_value = 5.73
    stamp = {'legacy_manager': None, 'stale_match': 2}.get(reason, 3)
    node.on_localization_state(localization(stamp))
    node.on_cmd_vel_received(twist)
    assert node.last_sent_motion == 'stop' and publish.call_count == 2
    clock.monotonic.return_value = 6.02
    node.last_clean_scan_start = 5.82
    node.on_cmd_vel_received(twist)
    assert node.last_sent_motion == 'drive:-34:34'


def test_invalid_encoder_blocks_autonomy_and_manual_takes_priority():
    from lidar_odometry import is_autonomous_odom_ready
    node = SimpleNamespace(manual_active_until=0, encoder_guard=EncoderSampleGuard(),
        _brake_if_unlocalized=Mock(return_value=False),
        _pose_lock=nullcontext(), pi_ws_connected=True, last_scan_points=180,
        has_prev_encoder_ticks=True, last_encoder_time=time.monotonic(), max_sensor_age_sec=1.,
        last_scan_time=time.monotonic(), allow_lidar_odom_fallback=False,
        _send_motion=Mock(), _apply_cmd_vel=Mock())
    ready = bridge_method('_is_autonomous_odom_ready', is_autonomous_odom_ready=is_autonomous_odom_ready)
    node._is_lidar_odom_ready_locked = bridge_method('_is_lidar_odom_ready_locked').__get__(node)
    node._is_autonomous_odom_ready = ready.__get__(node)
    bridge_method('on_cmd_vel_received')(node, object())
    node._send_motion.assert_called_with('stop')
    node._apply_cmd_vel.assert_not_called()
    check(node.encoder_guard, counts())
    node.manual_active_until = time.monotonic() + 10
    bridge_method('on_cmd_vel_received')(node, object())
    node._apply_cmd_vel.assert_not_called()
    node.manual_active_until = 0
    bridge_method('on_cmd_vel_received')(node, 'nav-message')
    node._apply_cmd_vel.assert_called_once_with('nav-message')
    now = time.monotonic()
    assert not ready(node, now + 1.1)
    node.last_scan_time = now + 1.1
    assert not ready(node, now + 1.1)
    node.last_encoder_time = now + 1.1
    assert ready(node, now + 1.1)
    node.pi_ws_connected = False
    assert not ready(node, now + 1.1)
    node.pi_ws_connected = True
    node.last_scan_time = now
    assert not ready(node, now + 1.1)


@pytest.mark.parametrize("stale,elapsed", [(True, .05), (False, .81)])
def test_motion_timer_brakes_without_further_cmd_vel_and_retries(stale, elapsed):
    override = Mock()
    override.is_set.return_value = False
    node = SimpleNamespace(
        _override_requested=override, desired_motion="left", last_sent_motion="left",
        manual_active_until=0., last_cmd_time=4., _turn_pulse_started=4.,
        current_vx=0., current_wz=.35, _is_autonomous_odom_ready=lambda now: not stale,
        _brake_if_unlocalized=Mock(return_value=False), _send_motion=Mock(),
        mqtt_cmd=SimpleNamespace(stop_retry_due=False))
    check_deadline = bridge_method('_check_motion_deadline')
    check_deadline(node, 4. + elapsed)
    node._send_motion.assert_called_once_with('stop')
    assert node.desired_motion == 'stop' and node.current_wz == 0. and node._turn_pulse_started is None
    node.last_sent_motion = 'stop'
    node.mqtt_cmd.stop_retry_due = True
    check_deadline(node, 5.2)
    assert node._send_motion.call_count == 2
    node.mqtt_cmd.stop_retry_due = False
    check_deadline(node, 5.5)
    assert node._send_motion.call_count == 2


def test_discrete_heartbeat_always_carries_manual_pwm_after_speed_change():
    clock = SimpleNamespace(monotonic=Mock(return_value=5.))
    publish = Mock(return_value=True)
    node = SimpleNamespace(
        nav_turn_guard=None, nav_straight_cfg=None, manual_active_until=6.,
        last_sent_motion='stop', _brake_if_unlocalized=Mock(return_value=False),
        mqtt_cmd=SimpleNamespace(publish_command=publish, stop_retry_due=False))
    send = bridge_method('_send_motion', time=clock)
    send(node, 'forward', 30)
    clock.monotonic.return_value = 5.11
    send(node, 'forward', 30)
    send(node, 'forward', 24)
    assert [call.kwargs['speed'] for call in publish.call_args_list] == [30, 30, 24]


def test_manual_reverse_cancels_nav_once_then_reaches_existing_motor_interlock():
    node = SimpleNamespace(manual_active_until=0, on_nav_cancel=Mock(), _apply_cmd_vel=Mock())
    message = SimpleNamespace(linear=SimpleNamespace(x=-.12), angular=SimpleNamespace(z=0))
    callback = bridge_method('on_manual_cmd_vel')
    callback(node, message)
    callback(node, message)
    node.on_nav_cancel.assert_called_once()
    assert node._apply_cmd_vel.call_count == 2
    assert node.manual_active_until > time.monotonic()


def test_phantom_channel_while_still_is_excluded_and_partner_used():
    from encoder_guard import side_tick_deltas
    guard = EncoderSampleGuard()
    prev, m1 = counts(), 0
    for _ in range(3):  # M1 counts backwards ~0.6 m/s while the robot stands still
        m1 -= 100
        assert not check(guard, counts(m1), prev)
        prev = counts(m1)
    assert guard.excluded == {'m1'}
    for _ in range(5):  # still with the phantom: recovers after the normal clean samples
        m1 -= 100
        check(guard, counts(m1), prev)
        prev = counts(m1)
    assert guard.valid
    # real forward motion: left side follows M2, phantom M1 ignored
    cur = counts(m1 - 100, 10, 10, 10)
    assert check(guard, cur, prev)
    assert side_tick_deltas(cur, prev, SIGNS, guard.excluded) == (10.0, 10.0)


def test_disagreement_while_moving_still_rejects():
    guard = EncoderSampleGuard()
    for _ in range(5):
        assert not check(guard, counts(0, 60, 60, 60))
    assert guard.excluded == set()


def test_partner_of_excluded_wheel_is_never_excluded():
    guard = EncoderSampleGuard()
    guard.excluded = {'m1'}
    guard._track_phantom({'m1': 0.0, 'm2': -0.6, 'm3': 0.0, 'm4': 0.0})
    for _ in range(3):
        guard._track_phantom({'m1': 0.0, 'm2': -0.6, 'm3': 0.0, 'm4': 0.0})
    assert guard.excluded == {'m1'}


def test_known_bad_m1_excluded_from_start_does_not_cancel_a_moving_route():
    # 27/11: M1 noise while driving (M1=-0.61, M2=+0.04 m/s) cancelled Nav2 mid-route
    # before phantom detection (parked robot only) could exclude it.
    guard = EncoderSampleGuard(excluded=['m1'])
    moving = counts(-97, 6, 6, 6)
    assert check(guard, moving)
    assert guard.valid and guard.excluded == {'m1'}


def test_exclusion_never_removes_both_wheels_of_one_side():
    guard = EncoderSampleGuard(excluded=['m1', 'm2', 'bogus'])
    assert guard.excluded == {'m1'}
    # Left side is now M2 alone: left wheels driving, right still = a valid pivot.
    assert check(guard, counts(0, 100, 0, 0))
    # ...but an impossible speed on the remaining channel is still rejected.
    assert not check(guard, counts(0, 400, 0, 0)) and 'IMPOSSIBLE' in guard.fault
