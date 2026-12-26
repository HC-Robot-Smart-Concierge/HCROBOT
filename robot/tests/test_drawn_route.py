"""Exact drawn-route following: samples stay on the admin's segments, progress is monotonic."""

import ast
import math
import os
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "ros2_configs"))

from drawn_route import (  # noqa: E402
    WINDOW_HANDOFF_M, advance, arc_lengths, densify, reached_end, samples_ahead, straight_span,
    tracking_window_end, turnaround_indices,
)
from obstacle_detour import DetourGrid  # noqa: E402
import workflow_obstacle_detour as detour_module  # noqa: E402
from workflow_navigation_logic import (  # noqa: E402
    HEALTH_UNAVAILABLE_REASON, LIDAR_UNAVAILABLE_REASON, ReadinessDebouncer,
    WAITABLE_PATH_HEALTH_REASONS, WRONG_MAP_REASON, route_pose_targets,
)


def pts(*xy, last_yaw=None):
    out = [dict(target_x=x, target_y=y) for x, y in xy]
    if last_yaw is not None:
        out[-1]["target_yaw"] = last_yaw
    return out


L_ROUTE = pts((0, 0), (1, 0), (1, 1))  # an L: right 1 m, then up 1 m


@pytest.mark.parametrize('origin,heading,length', [
    ((0, 0), 0, .85), ((-.558, -.075), .257, 1.78), ((40, -15), math.pi / 2, 6.25),
    ((-21, -10), -2.7, 17), ((37, 65), math.pi, 80),
])
def test_out_and_back_uses_one_window_per_straight_regardless_of_map(origin, heading, length):
    def position(fraction):
        return (origin[0] + math.cos(heading) * length * fraction,
                origin[1] + math.sin(heading) * length * fraction)

    far = position(1)
    samples = densify(pts(origin, position(.3), far, position(.8), origin, last_yaw=0))
    lengths = arc_lengths(samples)
    turn, = turnaround_indices(samples)
    assert tracking_window_end(samples[:turn + 1], lengths[:turn + 1], 0, origin) == turn + 1
    assert tracking_window_end(samples, lengths, turn, far) == len(samples)
    assert straight_span(samples[:turn + 1]) and straight_span(samples[turn:])
    assert not straight_span(samples)


def test_straight_window_reaches_bend_and_hands_off_to_short_lookahead_before_turning():
    samples = densify(pts((0, 0), (4, 0), (7, 0), (7, 3), (9, 3)))
    lengths = arc_lengths(samples)
    end = tracking_window_end(samples, lengths, 0, (0, 0))
    assert samples[end - 1][:2] == (7, 0)
    assert straight_span(samples[:end])
    handoff = next(i for i in range(end) if lengths[end - 1] - lengths[i] <= WINDOW_HANDOFF_M)
    extension = tracking_window_end(samples, lengths, handoff, samples[handoff][:2])
    assert extension > end
    assert not straight_span(samples[handoff:extension])
    assert samples[end - 1] in samples[handoff:extension]


def test_gradual_bend_cannot_become_one_long_straight_by_adding_more_markers():
    points = [(0., 0.)]
    for degrees in range(0, 90, 2):
        angle = math.radians(degrees)
        x, y = points[-1]
        points.append((x + .3 * math.cos(angle), y + .3 * math.sin(angle)))
    samples = densify(pts(*points))
    end = tracking_window_end(samples, arc_lengths(samples), 0, points[0])
    assert end < len(samples)
    assert not straight_span(samples[:end])


def test_longer_lookahead_only_on_drawn_straights():
    # Bearings wrap through +/- pi, and the saved endpoint yaw is unrelated.
    assert straight_span(densify(pts((1, 0), (.5, .01), (0, 0), last_yaw=0)))
    assert not straight_span(densify(pts((0, 0), (.6, 0))))
    assert not straight_span(densify(L_ROUTE))
    assert not straight_span(densify(pts((1, 0), (2, 0)), start=(0, 0)))
    assert not straight_span([(0, 0, 0, -1), (2, 0, 0, -1)])


@pytest.mark.parametrize('blocked', [-1, 99, 100])
def test_detour_cannot_squeeze_diagonally_between_two_blocked_cells(blocked):
    origin = SimpleNamespace(position=SimpleNamespace(x=0, y=0), orientation=SimpleNamespace(x=0, y=0, z=0, w=1))
    grid = SimpleNamespace(info=SimpleNamespace(width=2, height=2, resolution=.5, origin=origin),
                           data=[0, blocked, blocked, 0])
    area = DetourGrid(grid, [])
    assert area.search((0, 0), (1, 1)) is None
    grid.data[1] = 0
    assert area.search((0, 0), (1, 1)) == [(0, 0), (1, 0), (1, 1)]


def test_front_blockage_uses_fresh_lidar_when_sonar_is_missing(monkeypatch):
    monkeypatch.setattr(detour_module, 'time', SimpleNamespace(monotonic=lambda: 100))
    worker = detour_module.ObstacleDetourMixin()
    worker.health_at = 100
    worker.health = {'last_scan_age_sec': .2, 'lidar_clearances_cm': {'front': 30}}
    assert worker._front_obstacle_blocked()
    worker.health['lidar_clearances_cm']['front'] = 31
    assert not worker._front_obstacle_blocked()
    worker.health['lidar_clearances_cm']['front'] = 10
    worker.health['last_scan_age_sec'] = 2
    assert not worker._front_obstacle_blocked()


def test_failed_detours_back_off_but_clear_front_releases_wait_immediately(monkeypatch):
    monkeypatch.setattr(detour_module, 'time', SimpleNamespace(monotonic=lambda: 100))
    monkeypatch.setattr(detour_module, 'plan_detour', lambda *_: ([(0, 0, 0, -1), (1, 0, 0, -1)], 1))
    worker = detour_module.ObstacleDetourMixin()
    worker.costmap, worker.goal = object(), None
    worker._route_robot_pose = lambda: (0, 0, 0)
    worker._sonar = lambda: None
    worker.emit, worker._refresh_active_goals = Mock(), Mock()
    worker._try_turn_escape = Mock()
    worker._send_follow_path = Mock(return_value=SimpleNamespace(
        done=lambda: True, result=lambda: SimpleNamespace(status=6)))
    worker._wait_route_front_clear = Mock(side_effect=[False, False, False, False, True])
    worker._mark_blocked()
    assert worker._wait_or_detour([], [], 0, 200) == (0, 0)
    assert [c.args[0] - 100 for c in worker._wait_route_front_clear.call_args_list] == [30, 10, 20, 30, 30]
    assert worker._send_follow_path.call_count == 4
    worker._clear_blocked()
    assert worker.detour_retry_sec == detour_module.DETOUR_RETRY_SEC


def test_samples_lie_on_the_drawn_segments_not_a_shortcut():
    samples = densify(L_ROUTE)
    for x, y, _, _ in samples:
        on_first = abs(y) < 1e-9 and -1e-9 <= x <= 1 + 1e-9
        on_second = abs(x - 1) < 1e-9 and -1e-9 <= y <= 1 + 1e-9
        assert on_first or on_second  # never cuts the corner from (0,0) to (1,1)
    gaps = [math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(samples, samples[1:])]
    assert max(gaps) <= 0.05 + 1e-9


def test_heading_follows_each_segment_and_endpoint_yaw_is_kept():
    samples = densify(pts((0, 0), (1, 0), (1, 1), last_yaw=math.pi))
    assert samples[0][2] == 0.0
    # Samples 0-20 are the first metre (heading east), 21-40 the second (heading north).
    assert abs(samples[15][2] - 0.0) < 1e-9
    assert abs(samples[30][2] - math.pi / 2) < 1e-9
    assert samples[-1][2] == math.pi


def test_reached_index_marks_route_points_passed():
    samples = densify(L_ROUTE)
    assert samples[0][3] == 0
    assert samples[10][3] == 0          # on the way to point 1
    assert samples[20][3] == 1          # exactly at the corner (1, 0)
    assert samples[-1][3] == 2


def test_lead_in_from_robot_is_not_counted_as_route_progress():
    samples = densify(L_ROUTE, start=(-0.5, 0))
    assert samples[0][:2] == (-0.5, 0.0) and samples[0][3] == -1
    assert all(s[3] == -1 for s in samples[:10])
    assert samples[10][3] == 0


def test_progress_is_monotonic_and_does_not_jump_to_a_later_pass_of_a_loop():
    loop = densify(pts((0, 0), (2, 0), (2, 0.3), (0, 0.3), (0, 0.05)))  # back near the start
    p = advance(loop, (0.5, 0.0), 0)
    assert abs(loop[p][0] - 0.5) < 0.05 and loop[p][1] == 0.0
    # Robot slightly behind its last progress: never go backwards.
    assert advance(loop, (0.3, 0.0), p) == p
    # Near the start again early in the run: must not jump to the end of the loop.
    assert advance(loop, (0.0, 0.05), 0) < 5


def test_far_from_the_line_keeps_last_progress():
    samples = densify(L_ROUTE)
    assert advance(samples, (0.5, 2.0), 3) == 3


def test_samples_ahead_window_and_end_check():
    samples = densify(L_ROUTE)
    ahead = samples_ahead(samples, 0)
    assert ahead and all(0.25 - 1e-9 <= s[0] <= 0.75 + 1e-9 for s in ahead)
    assert reached_end(samples, (1.0, 0.8))
    assert not reached_end(samples, (1.0, 0.5))


def executor_methods(clock):
    source = Path(__file__).resolve().parents[1] / 'ros2_configs' / 'workflow_executor.py'
    tree = ast.parse(source.read_text(encoding='utf-8'))
    executor = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == 'Executor')
    methods = [node for node in executor.body if isinstance(node, ast.FunctionDef) and node.name in (
        '_follow_drawn_route', '_approach_route_entry', '_wait_route_front_clear', '_wait_point_free',
        'run_route_laps', 'on_nav_cancel', 'spin_checked',
    )]
    scope = dict(globals(), time=SimpleNamespace(monotonic=clock),
                 GoalStatus=SimpleNamespace(STATUS_SUCCEEDED=4, STATUS_CANCELED=5),
                 goal_cell_allowed=lambda *_: True, ROUTE_ENTRY_TOLERANCE_M=.25, ROUTE_ENTRY_SETTLE_SECONDS=1.5,
                 INVALID_CONTROLLER=101, NO_VALID_CONTROL=106, FAILED_TO_MAKE_PROGRESS=105,
                  ROUTE_RESUMED_DISTANCE_M=.06, MAX_ABORTS_WITHOUT_PROGRESS=3)
    exec(compile(ast.Module(body=methods, type_ignores=[]), str(source), 'exec'), scope)
    return scope


@pytest.mark.parametrize('start_away', [False, True])
def test_two_laps_on_the_same_start_use_contiguous_paths_and_finish_on_the_last_return(start_away):
    points = [(0, 0), (.8, 0), (.8, .95), (0, .95), (0, 0)] * 2
    steps = [{'params': point} for point in pts(*points, last_yaw=0)]
    targets = route_pose_targets(steps)
    samples = densify(targets)
    robot_index = 0
    windows = []
    at_entry = not start_away

    def move_to_entry(target):
        nonlocal at_entry
        assert not windows
        assert (target['target_x'], target['target_y'], target['target_yaw']) == (0, 0, 0)
        at_entry = True

    def drive_one_sample():
        nonlocal robot_index
        robot_index += 1

    def send_path(path, deadline):
        assert at_entry
        if windows:
            assert robot_index < windows[-1], 'extend the path while the prior goal is still running'
        assert path[0] == samples[robot_index]
        goal_index = samples.index(path[-1])
        windows.append(goal_index)
        return SimpleNamespace(done=lambda: robot_index == goal_index,
                               result=lambda: SimpleNamespace(status=4))

    scope = executor_methods(lambda: 100)
    worker = SimpleNamespace(active_goals=0, follow_client=object(), costmap=object(), costmap_at=100,
                             index=0, round=0, route_resuming=False, goal=None, _wait_action_server=Mock(),
                             _route_robot_xy=lambda: samples[robot_index][:2] if at_entry else (-1.16, 0),
                             reason=lambda: None,
                             move=Mock(side_effect=move_to_entry), emit=Mock(),
                             _send_follow_path=send_path, spin_checked=drive_one_sample,
                             _advance_route_progress=Mock(), _refresh_active_goals=Mock(),
                             _clear_blocked=Mock(), _wait_point_free=Mock(return_value=0))
    worker._approach_route_entry = scope['_approach_route_entry'].__get__(worker)

    scope['_follow_drawn_route'](worker, steps)

    assert worker.move.call_count == int(start_away)
    assert windows == sorted(set(windows))
    assert windows[0] < next(i for i, sample in enumerate(samples) if sample[3] >= 4)
    assert robot_index == windows[-1] == len(samples) - 1
    completed = [call.args[0] for call in worker._advance_route_progress.call_args_list]
    assert completed == sorted(completed)
    assert completed[-1] == len(steps) - 1


@pytest.mark.parametrize('samples_short_of_turn', [0, 4])
def test_return_leg_is_not_sent_until_nav2_reaches_the_turnaround(samples_short_of_turn):
    start = (0.8458164557782621, 0.19643498165242335)
    end = (2.369438322117719, 0.22699866998587437)
    steps = [{'params': point} for point in pts(start, end, start, last_yaw=0)]
    samples = densify(route_pose_targets(steps))
    turn, = turnaround_indices(samples)
    turn_stop = turn - samples_short_of_turn
    robot_index = 0
    turn_confirmed = False
    windows = []

    def drive_one_sample():
        nonlocal robot_index
        robot_index += 1

    def send_path(path, _deadline):
        nonlocal robot_index
        goal = samples.index(path[-1])
        windows.append(goal)
        if not turn_confirmed:
            assert goal <= turn, 'the outbound path cannot end on the return leg'
        elif robot_index < turn:
            assert robot_index == turn_stop
            robot_index = turn + samples_short_of_turn  # same position on the return segment

        def result():
            nonlocal turn_confirmed
            if goal == turn:
                turn_confirmed = True
            return SimpleNamespace(status=4)

        stop = turn_stop if goal == turn else goal
        return SimpleNamespace(done=lambda: robot_index == stop, result=result)

    run = executor_methods(lambda: 100)['_follow_drawn_route']
    worker = SimpleNamespace(active_goals=0, follow_client=object(), costmap=object(), costmap_at=100,
                             index=0, round=0, route_resuming=False, goal=None, _wait_action_server=Mock(),
                             _route_robot_xy=lambda: samples[robot_index][:2], emit=Mock(),
                             _send_follow_path=send_path, spin_checked=drive_one_sample,
                             _advance_route_progress=Mock(), _refresh_active_goals=Mock(), _clear_blocked=Mock())
    run(worker, steps)
    assert turn in windows and turn_confirmed
    assert windows[-1] == len(samples) - 1


@pytest.mark.parametrize(('mode', 'moves', 'error'), [
    ('settles', 1, None),
    ('missing_transform', 1, None),
    ('retry_succeeds', 2, None),
    ('stays_far', 2, '42 cm sau hai lần tiếp cận'),
    ('loses_localization', 1, 'Chưa xác nhận được định vị'),
])
def test_route_entry_waits_for_valid_pose_before_retrying(mode, moves, error):
    now = 100.0

    def spin():
        nonlocal now
        now += .25

    def robot_xy():
        if mode == 'missing_transform' and now < 100.5:
            raise RuntimeError('Chưa có vị trí robot trên map')
        if mode in ('settles', 'missing_transform') and now >= 100.5:
            return (.24, 0)
        if mode == 'retry_succeeds' and worker.move.call_count == 2:
            return (.24, 0)
        return (.42, 0)

    def reason():
        if mode == 'loses_localization' and worker.move.call_count:
            return 'Robot chưa định vị'
        return None

    worker = SimpleNamespace(move=Mock(), emit=Mock(), reason=reason, spin_checked=spin, _route_robot_xy=robot_xy)
    approach = executor_methods(lambda: now)['_approach_route_entry']
    target = {'target_x': 0.0, 'target_y': 0.0, 'target_yaw': 0.0, 'timeout_sec': 8}
    if error:
        with pytest.raises(RuntimeError, match=error):
            approach(worker, target, 106)
    else:
        approach(worker, target, 106)

    assert worker.move.call_count == moves
    assert worker.move.call_args_list[0].args[0]['timeout_sec'] == 6
    if moves == 2:
        assert worker.move.call_args_list[1].args[0]['timeout_sec'] == 4.5


@pytest.mark.parametrize('blocked_for, stopped_at, front_sensor_blocked, costmap_resumes_at, outage_until, outage_reason', [
    (6, None, True, 0, 0, LIDAR_UNAVAILABLE_REASON),
    (25, None, True, 0, 0, LIDAR_UNAVAILABLE_REASON),
    (45, None, True, 0, 0, LIDAR_UNAVAILABLE_REASON),
    (300, None, True, 0, 0, LIDAR_UNAVAILABLE_REASON),
    (300, 75, True, 0, 0, LIDAR_UNAVAILABLE_REASON),
    (75, None, False, 0, 0, LIDAR_UNAVAILABLE_REASON),
    (6, None, True, 12, 0, LIDAR_UNAVAILABLE_REASON),
    (6, None, True, 0, 10, LIDAR_UNAVAILABLE_REASON),
    (6, None, True, 12, 10, HEALTH_UNAVAILABLE_REASON),
    (300, 75, True, 0, 90, LIDAR_UNAVAILABLE_REASON),
])
def test_wait_for_obstacle_clear_and_resume_same_route(
    blocked_for, stopped_at, front_sensor_blocked, costmap_resumes_at, outage_until, outage_reason, monkeypatch,
):
    steps = [{'params': point} for point in pts((0, 0), (.75, 0), last_yaw=0)]
    samples = densify(route_pose_targets(steps))
    now, robot_index = 100.0, 0
    sent_at = []
    driving = False
    scope = executor_methods(lambda: now)
    # A lingering costmap cell at the side must not veto the attempt once the front clears.
    scope['goal_cell_allowed'] = lambda *_: not sent_at

    def spin():
        nonlocal now, robot_index
        now += .25
        if now >= 100 + costmap_resumes_at:
            worker.costmap_at = now
        if stopped_at is not None and now >= 100 + stopped_at:
            scope['on_nav_cancel'](worker, None)
        if worker.interrupted:
            raise RuntimeError('Đã nhận yêu cầu dừng')
        if driving:
            robot_index += 1

    def send_path(path, _deadline):
        nonlocal driving
        sent_at.append(now)
        assert path == samples
        if now < 100 + blocked_for:
            failure = SimpleNamespace(status=6, result=SimpleNamespace(error_code=106, error_msg=''))
            return SimpleNamespace(done=lambda: True, result=lambda: failure)
        driving = True
        return SimpleNamespace(done=lambda: robot_index == len(samples) - 1,
                               result=lambda: SimpleNamespace(status=4))

    worker = SimpleNamespace(active_goals=0, follow_client=object(), costmap=object(), costmap_at=100,
                             index=0, round=0, route_resuming=False, goal=None, interrupted=False, _wait_action_server=Mock(),
                             reason=lambda: outage_reason if now < 100 + outage_until else None,
                             _route_robot_xy=lambda: samples[robot_index][:2], emit=Mock(),
                             _send_follow_path=send_path, readiness=ReadinessDebouncer(),
                             check_control=Mock(), check_guest_interrupt=Mock(), check_battery=Mock(), get_logger=Mock(),
                             sample_escort_navigation=Mock(),
                             _advance_route_progress=Mock(), _refresh_active_goals=Mock())
    scope['rclpy'] = SimpleNamespace(spin_once=lambda *_args, **_kwargs: spin())
    worker.spin_checked = lambda **kwargs: scope['spin_checked'](worker, **kwargs)
    monkeypatch.setattr(detour_module, 'time', SimpleNamespace(monotonic=lambda: now))
    worker.detour_at, worker.detour_tried = None, False
    worker._front_obstacle_blocked = lambda: front_sensor_blocked and now < 100 + blocked_for
    worker._try_turn_escape = Mock()
    worker._keep_sonar_alive = Mock()
    worker._drive_detour = Mock(return_value=None)  # no way round: keep waiting
    for name in ('_mark_blocked', '_clear_blocked', '_wait_or_detour'):
        setattr(worker, name, getattr(detour_module.ObstacleDetourMixin, name).__get__(worker))
    worker._wait_route_front_clear = lambda until: scope['_wait_route_front_clear'](worker, until)

    if stopped_at is not None:
        with pytest.raises(RuntimeError, match='yêu cầu dừng'):
            scope['_follow_drawn_route'](worker, steps)
        assert sent_at == [100]
        assert now == 100 + stopped_at
    else:
        scope['_follow_drawn_route'](worker, steps)
        sensor_ready_at = outage_until + 1 if outage_until else 0
        resumed_at = 100 + max(blocked_for, costmap_resumes_at, sensor_ready_at)
        # After a detour attempt found no way, the costmap is confirmed again for up to 1 s.
        assert resumed_at <= sent_at[-1] <= resumed_at + worker._drive_detour.called
        if front_sensor_blocked:
            assert len(sent_at) == 2 and sent_at[0] == 100
        else:
            assert len(sent_at) > 2
        assert robot_index == len(samples) - 1
    assert [call.args[0] for call in worker.emit.call_args_list].count('STEP_RETRY') == 1 + bool(outage_until)
    assert not worker.route_collision_waiting
    assert detour_module.DETOUR_AFTER_SEC == 30.0
    assert worker._drive_detour.called == (blocked_for > detour_module.DETOUR_AFTER_SEC and outage_until < 75)


@pytest.mark.parametrize('waiting_for_path, reason', [
    (False, LIDAR_UNAVAILABLE_REASON),
    (True, WRONG_MAP_REASON),
])
def test_readiness_still_stops_motion_or_wrong_map(waiting_for_path, reason):
    now = 0.0
    scope = executor_methods(lambda: now)
    scope['rclpy'] = SimpleNamespace(spin_once=Mock())
    worker = SimpleNamespace(reason=lambda: reason, readiness=ReadinessDebouncer(),
                             check_control=Mock(), check_guest_interrupt=Mock(), check_battery=Mock(), get_logger=Mock())
    with pytest.raises(RuntimeError, match=reason):
        scope['spin_checked'](worker, waiting_for_path=waiting_for_path)
        now = 3.0
        scope['spin_checked'](worker, waiting_for_path=waiting_for_path)


@pytest.mark.parametrize('robot', [(.4, 0), (.4, .3)])
def test_after_a_guest_hold_it_follows_the_drawn_line_and_does_not_fail_on_a_covered_point(robot):
    steps = [{'params': point} for point in pts((1, 0), (1, 1), last_yaw=0)]
    paths = []

    class Sent(Exception):
        pass

    def send_path(path, _deadline):
        paths.append(path)
        raise Sent

    scope = executor_methods(lambda: 100)
    scope['goal_cell_allowed'] = lambda *_: False  # someone stands on both route points
    worker = SimpleNamespace(active_goals=0, follow_client=object(), costmap=object(), costmap_at=100,
                             index=1, round=0, route_resuming=True, goal=None, _wait_action_server=Mock(),
                             move=Mock(), emit=Mock(), _send_follow_path=send_path, _clear_blocked=Mock(),
                             _route_robot_xy=lambda: robot)
    with pytest.raises(Sent):
        scope['_follow_drawn_route'](worker, steps)
    worker.move.assert_not_called()
    assert paths[0][0][:2] == robot
    assert any(math.dist(p[:2], (1, 0)) < 1e-6 for p in paths[0])


def test_a_later_round_waits_for_the_first_point_to_be_free():
    now = 100.0
    scope = executor_methods(lambda: now)
    scope['goal_cell_allowed'] = lambda *_: now >= 130

    def spin():
        nonlocal now
        now += 1

    worker = SimpleNamespace(round=1, costmap=object(), emit=Mock(), spin_checked=spin)
    assert scope['_wait_point_free'](worker, {'target_x': 0, 'target_y': 0}) == 30
    assert worker.emit.call_count == 1


@pytest.mark.parametrize('forever, laps', [(False, 1), (True, 4)])
def test_endless_route_repeats_until_stopped(forever, laps):
    steps = [{'title': 'A', 'params': {}}, {'title': 'B', 'params': {'route_forever': forever}}]
    runs = []

    class Stopped(Exception):
        pass

    def run_route(_steps, end, continuing=False):
        runs.append((worker.index, continuing))
        worker.index = end - 1
        if forever and len(runs) == 4:
            raise Stopped

    worker = SimpleNamespace(index=0, emit=Mock(), run_route=run_route)
    run = executor_methods(lambda: 100)['run_route_laps']
    if forever:
        with pytest.raises(Stopped):
            run(worker, steps, 2)
    else:
        run(worker, steps, 2)
    assert runs == [(0, False)] + [(0, True)] * (laps - 1)
    assert worker.emit.call_count == 2 * (laps - 1)


def test_front_obstacle_escape_backs_up_and_turns_toward_open_side(monkeypatch):
    now = 10.0
    monkeypatch.setattr(detour_module, 'time', SimpleNamespace(monotonic=lambda: now))

    class FakeWorker(detour_module.ObstacleDetourMixin):
        def __init__(self):
            self.health_at = 10.0
            self.health = {
                'scan_packets': 1,
                'last_scan_age_sec': 0.1,
                'pi_sonar': {
                    'sonar': {'front': 12.0, 'rear': 60.0, 'left': 80.0, 'right': 30.0},
                    'thresholds': {'forward': 15.0, 'backward': 12.0, 'left': 15.0, 'right': 15.0},
                },
                'lidar_clearances_cm': {'front': 12.0, 'rear': 60.0, 'left': 80.0, 'right': 30.0, 'turn': 15.0},
            }
            self.emit = Mock()
            self.request_sonar = Mock()
            self._back_up_for_escape = Mock(return_value=True)
            self._spin_for_escape = Mock(return_value=True)

        def spin_checked(self, **_kwargs):
            nonlocal now
            now += 0.2
            self.health['scan_packets'] += 1
            self.health_at = now
            return False

    worker = FakeWorker()
    assert worker._try_front_obstacle_escape() is True
    worker._back_up_for_escape.assert_called_once_with(detour_module.ESCAPE_BACKUP_M)
    worker._spin_for_escape.assert_called_once_with(detour_module.ESCAPE_TURN_RAD)
    # Second call in same blockage does not repeat
    assert worker._try_front_obstacle_escape() is False


def test_front_obstacle_escape_spins_directly_when_rear_blocked_but_turn_clear(monkeypatch):
    monkeypatch.setattr(detour_module, 'time', SimpleNamespace(monotonic=lambda: 10.0))

    class FakeWorker(detour_module.ObstacleDetourMixin):
        def __init__(self):
            self.health_at = 10.0
            self.health = {
                'scan_packets': 1,
                'last_scan_age_sec': 0.1,
                'pi_sonar': {
                    'sonar': {'front': 12.0, 'rear': 15.0, 'left': 20.0, 'right': 90.0},
                    'thresholds': {'forward': 15.0, 'backward': 12.0, 'left': 15.0, 'right': 15.0},
                },
                'lidar_clearances_cm': {'front': 12.0, 'rear': 15.0, 'left': 20.0, 'right': 90.0, 'turn': 12.0},
            }
            self.emit = Mock()
            self._back_up_for_escape = Mock(return_value=True)
            self._spin_for_escape = Mock(return_value=True)

    worker = FakeWorker()
    assert worker._try_front_obstacle_escape() is True
    worker._back_up_for_escape.assert_not_called()
    worker._spin_for_escape.assert_called_once_with(-detour_module.ESCAPE_TURN_RAD)
