"""Test the real executor logic with fake action futures; never start ROS/motors."""
import ast
import json
import math
from pathlib import Path
import sys
from types import SimpleNamespace as NS
from unittest.mock import Mock

import pytest

CONFIG = Path(__file__).resolve().parents[1] / 'ros2_configs'
sys.path.insert(0, str(CONFIG))
import drawn_route
import workflow_guest_hold
from workflow_battery import BatteryBranchMixin, LowBattery, battery_presentation_duration, nearest_charger
from workflow_guest_hold import GuestHoldMixin, LocalizationHold
from workflow_obstacle_detour import ObstacleDetourMixin
from workflow_navigation_logic import (
    ReadinessDebouncer, readiness_reason, goal_cell_allowed, route_segment_end, route_pose_targets, route_window_end,
    WAITABLE_PATH_HEALTH_REASONS, route_rejoin_xy,
)


class Future:
    def __init__(self, result): self.value = result
    def done(self): return True
    def result(self): return self.value


@pytest.fixture
def worker(tmp_path):
    tree = ast.parse((CONFIG / 'workflow_executor.py').read_text(encoding='utf-8'))
    nodes = [n for n in tree.body if isinstance(n, ast.ClassDef)]
    for n in nodes:
        if n.name == 'Executor':
            n.body = [method for method in n.body if getattr(method, 'name', None) != '__init__']
    clock = NS(value=100.0)
    def spin(*args, **kwargs): clock.value += .1
    def goal():
        return NS(pose=NS(header=NS(), pose=NS(position=NS(), orientation=NS())))
    env = {'Node': object, 'GuestHoldMixin': GuestHoldMixin, 'ObstacleDetourMixin': ObstacleDetourMixin,
           'BatteryBranchMixin': BatteryBranchMixin, 'LowBattery': LowBattery,
           'nearest_charger': nearest_charger, 'battery_presentation_duration': battery_presentation_duration,
           'ReadinessDebouncer': ReadinessDebouncer, 'readiness_reason': readiness_reason,
           'WAITABLE_PATH_HEALTH_REASONS': WAITABLE_PATH_HEALTH_REASONS,
           'ROUTE_MODE': 'planner', 'ROUTE_ENTRY_TOLERANCE_M': 0.25, 'ROUTE_ENTRY_SETTLE_SECONDS': 1.5,
           'DRAWN_ROUTE_CONTROLLER': 'FollowDrawnPath', 'INVALID_CONTROLLER': 101, 'NO_VALID_CONTROL': 102,
           'STRAIGHT_CONTROLLER': 'FollowDrawnStraight', 'straight_span': drawn_route.straight_span,
           'FollowPath': NS(Goal=NS), 'RosPath': lambda: NS(header=NS(), poses=[]),
           'FAILED_TO_MAKE_PROGRESS': 103, 'MAX_ABORTS_WITHOUT_PROGRESS': 3, 'ROUTE_RESUMED_DISTANCE_M': 0.06,
           'time': NS(monotonic=lambda: clock.value, time=lambda: clock.value),
           'rclpy': NS(spin_once=spin), 'json': json, 'math': math, 'Empty': object,
           'NavigateToPose': NS(Goal=goal), 'NavigateThroughPoses': NS(Goal=lambda: NS(poses=[])),
           'PoseStamped': lambda: goal().pose, 'Path': Path, '__file__': str(CONFIG / 'workflow_executor.py'),
           'GoalStatus': NS(STATUS_SUCCEEDED=4, STATUS_CANCELED=5), 'route_segment_end': route_segment_end,
           'route_pose_targets': route_pose_targets, 'route_window_end': route_window_end,
           'goal_cell_allowed': goal_cell_allowed, 'route_rejoin_xy': route_rejoin_xy, 'String': NS}
    exec(compile(ast.Module(body=nodes, type_ignores=[]), 'executor', 'exec'), env)
    worker = env['Executor']()
    worker.plan = {'config': {}}
    worker.escort_navigation = None
    worker.setup_guest_hold(worker.plan)
    worker.setup_battery_branch(worker.plan)
    worker.control = tmp_path / 'control.json'
    worker.control.write_text(json.dumps({'cancel': False, 'expires_at': 200}))
    worker.interrupted = False
    worker.round = worker.index = 0
    worker.statuses, worker.statuses_by_action, worker.finished_goal_ids = [], {}, set()
    worker.active_goals = 0
    worker.goal = worker.goal_future = None
    worker.emit = Mock()
    worker.reason = Mock(return_value=None)
    worker.check_control = Mock(wraps=worker.check_control)
    worker.spin_checked = Mock(side_effect=lambda: spin())
    origin = NS(position=NS(x=0, y=0), orientation=NS(x=0, y=0, z=0, w=1))
    worker.costmap = NS(info=NS(width=4, height=4, resolution=1, origin=origin), data=[0]*16)
    worker.costmap_at = 100
    worker.get_clock = lambda: NS(now=lambda: NS(to_msg=lambda: NS(sec=100, nanosec=0)))
    handle = NS(accepted=True, goal_id=NS(uuid=[1]*16),
                get_result_async=Mock(return_value=Future(NS(status=4))),
                cancel_goal_async=Mock(return_value=Future(None)))
    worker.client = NS(send_goal_async=Mock(return_value=Future(handle)), server_is_ready=lambda: True)
    worker.follow_client = NS(send_goal_async=Mock(return_value=Future(handle)), server_is_ready=lambda: True)
    worker.straight_controller_enabled = True
    worker.route_client = NS(send_goal_async=Mock(return_value=Future(handle)), server_is_ready=lambda: True)
    worker.route_context = None
    worker.route_sequence = 0
    worker._route_robot_xy = Mock(return_value=(0, 0))
    worker.stop_pub = NS(publish=Mock())
    worker.handle, worker.clock = handle, clock
    worker.cancel_exception = env['RunCancelled']
    return worker


def route_steps():
    return [{'step_id': f'p{i}', 'type': 'MOVE', 'title': f'Point {i}', 'params': {
        'source_route_id': 'route', 'source_route_step_id': 'patrol',
        'target_x': x, 'target_y': y, 'target_yaw': .7, 'timeout_sec': 120,
    }} for i, (x, y) in enumerate([(1, 1), (2, 1), (2, 2)])]


def test_checkpoint_enters_only_the_unfinished_suffix_and_preserves_round(worker):
    worker.plan = {'steps': route_steps(), 'config': {'repeat_mode': 'COUNT', 'repeat_count': 2, 'interval_seconds': 0},
                   'resume': {'run_id': 'previous', 'round': 1, 'index': 1}}
    worker.execute()
    worker.route_client.send_goal_async.assert_called_once()
    goal = worker.route_client.send_goal_async.call_args.args[0]
    assert [(p.pose.position.x, p.pose.position.y) for p in goal.poses] == [(2, 1), (2, 2)]
    assert worker.round == 2
    assert [c.args[0] for c in worker.emit.call_args_list].count('STEP_COMPLETED') == 2


def test_checkpoint_corrupt_index_cannot_issue_goal(worker):
    worker.plan = {'steps': route_steps(), 'config': {'repeat_mode': 'COUNT', 'repeat_count': 1},
                   'resume': {'round': 0, 'index': -1}}
    with pytest.raises(RuntimeError, match='Mốc'):
        worker.execute()
    worker.route_client.send_goal_async.assert_not_called()


def test_checkpoint_rejoins_only_the_interrupted_drawn_segment(worker):
    enable_drawn_mode(worker)
    worker.plan = {'steps': route_steps(), 'config': {'repeat_mode': 'COUNT', 'repeat_count': 1},
                   'resume': {'run_id': 'previous', 'round': 0, 'index': 1, 'tracking': True}}
    worker._route_robot_xy.return_value = (2.05, 1.6)
    worker._send_follow_path = Mock(side_effect=worker.cancel_exception())
    with pytest.raises(worker.cancel_exception):
        worker.execute()
    samples = worker._send_follow_path.call_args.args[0]
    assert (samples[0][:2], samples[-1][:2]) == ((2, 1.6), (2, 2))
    assert not worker.route_rejoining


def test_route_uses_one_through_poses_action_without_stop_or_individual_move(worker):
    worker.plan = {'steps': route_steps(), 'config': {'repeat_mode': 'COUNT', 'repeat_count': 1, 'interval_seconds': 0}}
    worker.execute()
    worker.client.send_goal_async.assert_not_called()
    worker.route_client.send_goal_async.assert_called_once()
    goal = worker.route_client.send_goal_async.call_args.args[0]
    assert [(p.pose.position.x, p.pose.position.y) for p in goal.poses] == [(1, 1), (2, 1), (2, 2)]
    assert goal.poses[0].pose.orientation.z == pytest.approx(0)
    assert goal.poses[1].pose.orientation.z == pytest.approx(math.sin(math.pi / 4))
    assert goal.poses[-1].pose.orientation.z == pytest.approx(math.sin(.7 / 2))
    assert goal.behavior_tree.endswith('physical_route.xml')
    worker.stop_pub.publish.assert_not_called()
    assert [c.args[0] for c in worker.emit.call_args_list].count('STEP_COMPLETED') == 3


def test_startup_waits_for_route_discovery_without_requiring_single_pose_server(worker):
    worker.plan = {'steps': route_steps(), 'config': {'repeat_mode': 'COUNT', 'repeat_count': 1, 'interval_seconds': 0}}
    worker.client.server_is_ready = lambda: False
    worker.route_client.server_is_ready = lambda: worker.clock.value >= 100.6
    worker.execute()
    assert worker.clock.value >= 100.6
    worker.route_client.send_goal_async.assert_called_once()
    worker.client.send_goal_async.assert_not_called()


def test_startup_reports_missing_route_service_only_after_waiting_and_sends_no_goal(worker):
    worker.plan = {'steps': route_steps(), 'config': {'repeat_mode': 'COUNT', 'repeat_count': 1, 'interval_seconds': 0}}
    worker.route_client.server_is_ready = lambda: False
    with pytest.raises(RuntimeError, match='/navigate_through_poses'):
        worker.execute()
    assert worker.clock.value >= 115
    assert 'STARTED' not in [c.args[0] for c in worker.emit.call_args_list]
    worker.route_client.send_goal_async.assert_not_called()


def test_route_startup_waits_for_tf_before_reporting_started(worker):
    worker.plan = {'steps': route_steps(), 'config': {'repeat_mode': 'COUNT', 'repeat_count': 1, 'interval_seconds': 0}}
    def pose():
        if worker.clock.value < 100.6:
            raise RuntimeError('Chưa có vị trí robot trên map để bắt đầu tuyến.')
        return 0, 0
    worker._route_robot_xy.side_effect = pose
    worker.execute()
    assert worker.clock.value >= 100.6
    worker.route_client.send_goal_async.assert_called_once()


def test_cancel_during_route_discovery_is_obeyed_before_any_motion(worker):
    worker.plan = {'steps': route_steps()}
    worker.route_client.server_is_ready = lambda: False
    worker.control.write_text('{"cancel":true,"expires_at":300}')
    with pytest.raises(worker.cancel_exception):
        worker.execute()
    worker.route_client.send_goal_async.assert_not_called()


def test_route_feedback_tracks_intermediates_but_failure_never_completes_final_point(worker):
    def sent(goal, feedback_callback):
        feedback_callback(NS(feedback=NS(number_of_poses_remaining=2)))
        feedback_callback(NS(feedback=NS(number_of_poses_remaining=1)))
        feedback_callback(NS(feedback=NS(number_of_poses_remaining=0)))
        return Future(worker.handle)
    worker.route_client.send_goal_async.side_effect = sent
    worker.handle.get_result_async.return_value = Future(NS(status=6))
    with pytest.raises(RuntimeError, match='tuyến'):
        worker.follow_route(route_steps())
    assert [c.args[0] for c in worker.emit.call_args_list].count('STEP_COMPLETED') == 2
    assert worker.index == 2
    worker.stop_owned_goal()
    worker.handle.cancel_goal_async.assert_called_once()
    worker.stop_pub.publish.assert_called()


def test_route_does_not_merge_across_wait_or_independent_move(worker):
    steps = route_steps()
    steps += [{'step_id': 'pause', 'type': 'WAIT', 'params': {'duration_sec': 2}},
              {'step_id': 'dock', 'type': 'MOVE', 'params': {'target_x': 0, 'target_y': 0}}]
    worker.plan = {'steps': steps, 'config': {'repeat_mode': 'COUNT', 'repeat_count': 1, 'interval_seconds': 0}}
    worker.wait = Mock()
    worker.execute()
    worker.route_client.send_goal_async.assert_called_once()
    worker.client.send_goal_async.assert_called_once()
    worker.wait.assert_called_once_with(2)


def test_invalid_route_point_rejected_before_any_goal_is_sent(worker):
    worker.costmap.data[10] = 100
    with pytest.raises(RuntimeError, match='Điểm tuyến'):
        worker.follow_route(route_steps())
    worker.route_client.send_goal_async.assert_not_called()


def test_pose_status_cannot_hide_active_route_goal(worker):
    status = NS(status=2, goal_info=NS(goal_id=worker.handle.goal_id))
    worker.on_status(NS(status_list=[status]), 'route')
    worker.on_status(NS(status_list=[]))
    assert worker.active_goals == 1


def test_route_cancelled_while_waiting_for_acceptance_cancels_exact_handle(worker):
    worker.route_client.send_goal_async.return_value = Future(worker.handle)
    worker.future_result = Mock(side_effect=worker.cancel_exception('stop'))
    with pytest.raises(worker.cancel_exception):
        worker.follow_route(route_steps())
    worker.stop_owned_goal()
    worker.handle.cancel_goal_async.assert_called_once()
    assert worker.goal_future is not None


def test_closed_loop_extends_before_intermediate_goal_without_a_stop(worker):
    points = [(0, 0), (1, 0), (1, 1), (0, 0)]
    steps = [{'step_id': str(i), 'type': 'MOVE', 'params': {
        'source_route_id': 'loop', 'target_x': x, 'target_y': y,
    }} for i, (x, y) in enumerate(points)]
    def send(goal, feedback_callback):
        if worker.route_client.send_goal_async.call_count == 1:
            assert len(goal.poses) == 3  # never put the coincident finish in the initial window
            feedback_callback(NS(feedback=NS(number_of_poses_remaining=1,
                                            current_pose=NS(pose=NS(position=NS(x=1, y=0))))))
            result = NS(done=lambda: False)  # controller is still following the first window
            handle = NS(accepted=True, goal_id=NS(uuid=[2]*16), get_result_async=lambda: result)
            return Future(handle)
        assert [(p.pose.position.x, p.pose.position.y) for p in goal.poses] == [(1, 1), (0, 0)]
        return Future(worker.handle)
    worker.route_client.send_goal_async.side_effect = send
    worker.follow_route(steps)
    assert worker.route_client.send_goal_async.call_count == 2
    worker.stop_pub.publish.assert_not_called()
    worker.client.send_goal_async.assert_not_called()
    assert worker.index == 3


def test_cancel_during_route_extension_cancels_previous_and_new_handle(worker):
    previous = NS(accepted=True, goal_id=NS(uuid=[2]*16), cancel_goal_async=Mock(return_value=Future(None)))
    worker.goal = previous
    worker.goal_future = Future(worker.handle)
    worker.stop_owned_goal()
    previous.cancel_goal_async.assert_called_once()
    worker.handle.cancel_goal_async.assert_called_once()


def test_move_waits_for_its_action_result_and_does_not_accept_a_failed_goal(worker):
    worker.handle.get_result_async.return_value = Future(NS(status=6))  # aborted
    with pytest.raises(RuntimeError, match='status=6'):
        worker.move({'target_x': 1, 'target_y': 1})
    worker.emit.assert_not_called()
    worker.stop_owned_goal()
    worker.handle.cancel_goal_async.assert_called_once()
    worker.stop_pub.publish.assert_called()


def test_succeeded_goal_can_be_followed_by_another_without_stale_status_blocking(worker):
    status = NS(status=2, goal_info=NS(goal_id=worker.handle.goal_id))
    worker.statuses = [status]  # old status update for our own goal
    worker.move({'target_x': 1, 'target_y': 1})
    assert worker.active_goals == 0
    assert worker.goal is None
    worker.move({'target_x': 2, 'target_y': 1})
    assert worker.client.send_goal_async.call_count == 2


def test_external_goal_and_blocked_cell_are_rejected_without_sending(worker):
    worker.active_goals = 1
    with pytest.raises(RuntimeError):
        worker.move({'target_x': 1, 'target_y': 1})
    worker.active_goals = 0
    worker.costmap.data[5] = 100
    with pytest.raises(RuntimeError):
        worker.move({'target_x': 1, 'target_y': 1})
    worker.client.send_goal_async.assert_not_called()


def test_expired_lease_and_cancel_file_stop_execution(worker):
    worker.clock.value = 201
    with pytest.raises(RuntimeError, match='lease'):
        worker.check_control()
    worker.control.write_text('{"cancel":true,"expires_at":300}')
    with pytest.raises(worker.cancel_exception):
        worker.check_control()


def test_schedule_end_still_stops_workflow_with_valid_lease(worker):
    worker.plan['schedule_end_at'] = worker.clock.value
    with pytest.raises(worker.cancel_exception, match='kết thúc theo lịch'):
        worker.check_control()


def test_database_authorization_timeout_reports_actual_reason_instead_of_admin_stop(worker):
    worker.control.write_text(json.dumps({'cancel': True, 'expires_at': 200,
                                          'stop_reason': 'Backend không xác nhận được quyền quản lý lượt chạy trong 20 giây.'}))
    with pytest.raises(RuntimeError, match='quyền quản lý'):
        worker.check_control()


def test_repeats_apply_to_whole_workflow_and_interval_only_between_rounds(worker):
    worker.plan = {'steps': [
        {'step_id': 'a', 'type': 'MOVE', 'params': {'target_x': 1, 'target_y': 1}},
        {'step_id': 'b', 'type': 'WAIT', 'params': {'duration_sec': 2}},
    ], 'config': {'repeat_mode': 'COUNT', 'repeat_count': 2, 'interval_seconds': 4}}
    worker.move = Mock()
    worker.wait = Mock()
    worker.execute()
    assert worker.move.call_count == 2
    assert [c.args[0] for c in worker.wait.call_args_list] == [2, 4, 2]
    assert [c.args[0] for c in worker.emit.call_args_list].count('STEP_COMPLETED') == 4
    assert worker.emit.call_args.args[0] == 'COMPLETED'


def test_navigation_error_never_advances_or_emits_completed(worker):
    worker.plan = {'steps': [
        {'step_id': 'a', 'type': 'MOVE', 'params': {}},
        {'step_id': 'b', 'type': 'WAIT', 'params': {'duration_sec': 2}},
    ], 'config': {'repeat_mode': 'COUNT', 'repeat_count': 1, 'interval_seconds': 0}}
    worker.move = Mock(side_effect=RuntimeError('LOCALIZATION_LOST'))
    worker.wait = Mock()
    with pytest.raises(RuntimeError, match='LOCALIZATION_LOST'):
        worker.execute()
    worker.wait.assert_not_called()
    assert 'STEP_COMPLETED' not in [c.args[0] for c in worker.emit.call_args_list]
    assert 'COMPLETED' not in [c.args[0] for c in worker.emit.call_args_list]


def enable_drawn_mode(worker):
    env = worker.execute.__globals__
    for name in ('WINDOW_HANDOFF_M', 'advance', 'arc_lengths', 'densify', 'reached_end',
                 'tracking_window_end', 'turnaround_indices'):
        env[name] = getattr(drawn_route, name)
    env['ROUTE_MODE'] = 'drawn'


@pytest.mark.parametrize('resolution,ox,oy,angle', [
    (.025, -32., 12., 0.), (.05, 17., -9., 1.1), (.1, -5., -3., -math.pi / 2),
])
def test_new_map_tracks_all_markers_and_stops_at_wait_between_straights(worker, resolution, ox, oy, angle):
    enable_drawn_mode(worker)
    origin = NS(position=NS(x=ox, y=oy), orientation=NS(x=0, y=0, z=math.sin(angle / 2), w=math.cos(angle / 2)))
    width, height = math.ceil(14 / resolution), math.ceil(3 / resolution)
    worker.costmap = NS(info=NS(width=width, height=height, resolution=resolution, origin=origin),
                        data=[0] * (width * height))
    worker.plan['map_id'] = f'new_scan_{resolution}'
    def world(distance):
        return (ox + distance * math.cos(angle) - math.sin(angle),
                oy + distance * math.sin(angle) + math.cos(angle))

    steps = route_steps() + [{'type': 'WAIT', 'params': {'duration_sec': 3}}] + route_steps()
    for step, d in zip(steps, [1., 3., 7., None, 7., 9., 13.]):
        if d is not None:
            x, y = world(d)
            step['params'].update(target_x=x, target_y=y)
    worker._route_robot_xy.return_value = world(1)
    actions, completed, pending = [], [], []

    def drive(path, deadline):
        assert not pending
        actions.append((worker.index, path[0][:2], path[-1][:2]))
        pending.extend(reversed(path[1:]))
        return NS(done=lambda: not pending, result=lambda: NS(status=4))

    def tick():
        if pending:
            worker._route_robot_xy.return_value = pending.pop()[:2]

    worker.spin_checked.side_effect = tick
    worker._send_follow_path = drive
    worker.wait = lambda seconds: actions.append(('wait', seconds))
    worker.emit.side_effect = lambda kind, *args: completed.append(worker.index) if kind == 'STEP_COMPLETED' else None
    worker.run_steps(steps, {}, 0)
    assert actions == [(0, world(1), world(7)), ('wait', 3), (4, world(7), world(13))]
    assert completed == list(range(len(steps)))


def test_distant_pose_on_same_long_straight_cannot_silently_skip_markers(worker):
    enable_drawn_mode(worker)
    worker.costmap.info.resolution = 5
    steps = route_steps()
    steps[2]['params'].update(target_x=12, target_y=1)
    worker._route_robot_xy.return_value = (1., 1.)
    worker._send_follow_path = Mock(return_value=NS(done=lambda: False))
    worker._request_route_relocalization = Mock(side_effect=worker.cancel_exception)

    def jump():
        worker.clock.value += .25
        worker._route_robot_xy.return_value = (9., 1.)

    worker.spin_checked.side_effect = jump
    with pytest.raises(worker.cancel_exception):
        worker.run_route(steps, len(steps))
    worker._request_route_relocalization.assert_called_once()
    assert worker.index == 0


def test_profile_switch_preserves_the_drawn_points_and_short_lookahead_on_turns(worker):
    targets = route_pose_targets(route_steps())
    for route, profile in [(targets[:2], 'FollowDrawnStraight'), (targets, 'FollowDrawnPath')]:
        samples = drawn_route.densify(route)
        worker._send_follow_path(samples, 110)
        goal = worker.follow_client.send_goal_async.call_args.args[0]
        assert goal.controller_id == profile
        assert [(p.pose.position.x, p.pose.position.y) for p in goal.path.poses] == [s[:2] for s in samples]


def test_older_nav2_retries_the_same_straight_once_with_the_default_controller(worker):
    enable_drawn_mode(worker)
    worker._route_robot_xy.return_value = (1, 1)
    worker.get_logger = Mock()
    worker.handle.get_result_async.return_value = Future(NS(status=6, result=NS(error_code=101)))
    with pytest.raises(RuntimeError, match='FollowDrawnPath'):
        worker.run_route(route_steps(), 2)
    goals = [c.args[0] for c in worker.follow_client.send_goal_async.call_args_list]
    assert [g.controller_id for g in goals] == ['FollowDrawnStraight', 'FollowDrawnPath']
    assert goals[0].path.poses == goals[1].path.poses
    assert worker.index == 0


def test_guest_pause_resumes_on_the_current_segment_without_reversing_to_previous_marker(worker):
    enable_drawn_mode(worker)
    worker._route_robot_xy.return_value = (1, 1)
    worker._pause_for_guest = Mock()
    sent = []

    def interrupt(path, deadline):
        sent.append((path[0][:2], path[-1][:2]))
        if len(sent) == 1:
            worker._route_robot_xy.return_value = (1.6, 1.05)
            raise workflow_guest_hold.GuestHold('guest')
        raise worker.cancel_exception()

    worker._send_follow_path = interrupt
    with pytest.raises(worker.cancel_exception):
        worker.run_route(route_steps(), 2)
    assert sent == [((1, 1), (2, 1)), ((1.6, 1), (2, 1))]
    assert not worker.route_rejoining


def test_guest_escort_returns_to_the_interrupted_leg_not_the_marker_or_destination(worker):
    steps = route_steps()
    worker.plan['steps'] = steps
    worker.route_tracking_started = True
    worker._route_robot_xy.return_value = (1.6, 1.05)
    worker.move = Mock(side_effect=lambda _: setattr(worker._route_robot_xy, 'return_value', (2, 1.8)))
    worker._wait_navigation_ready = Mock()
    worker._approach_route_entry = Mock()
    worker.wait = Mock()
    worker._run_guest_escort({'id': 'demo', 'target': {'target_x': 2, 'target_y': 1.8}}, steps[0])
    target = worker._approach_route_entry.call_args.args[0]
    assert (target['target_x'], target['target_y']) == (1.6, 1)
    assert steps == route_steps()


def test_followup_escort_keeps_the_original_patrol_reentry(worker, monkeypatch):
    monkeypatch.setattr(workflow_guest_hold, "time", NS(monotonic=lambda: worker.clock.value,
                                                       time=lambda: worker.clock.value))
    worker.plan['steps'] = route_steps()
    worker.route_tracking_started = True
    worker._route_robot_xy.return_value = (1.6, 1.05)
    worker._approach_route_entry = Mock()
    worker._wait_navigation_ready = Mock()
    worker.move = Mock(side_effect=lambda _: setattr(worker._route_robot_xy, 'return_value', (2, 1.8)))
    first = dict(id='a', target={'target_x': 2}, hold_id='hold', arrival_wait_sec=7)
    second = dict(id='b', previous_id='a', target={'target_x': 3}, hold_id='hold', arrival_wait_sec=7)
    worker.last_control['guest_escort'] = first
    commands = iter([dict(first, arrival_spoken=True, wait_until=107), second,
                     dict(second, arrival_spoken=True, wait_until=107)])

    def tick():
        worker.clock.value += 1
        worker.last_control['guest_escort'] = next(commands, worker.last_control['guest_escort'])
        assert worker.clock.value <= 107

    worker.spin_checked.side_effect = tick
    worker._run_guest_escort(first, worker.plan['steps'][0])
    assert [call.args[0] for call in worker.move.call_args_list] == [first['target'], second['target']]
    worker._approach_route_entry.assert_called_once()
    target = worker._approach_route_entry.call_args.args[0]
    assert (target['target_x'], target['target_y']) == (1.6, 1)
    assert worker.clock.value == 107
    assert [call.args[0] for call in worker.emit.call_args_list] == [
        'GUEST_ESCORT_STARTED', 'GUEST_ESCORT_ARRIVED', 'GUEST_ESCORT_STARTED',
        'GUEST_ESCORT_ARRIVED', 'GUEST_ESCORT_RETURNING', 'GUEST_ESCORT_FINISHED']


@pytest.mark.parametrize('update', [
    dict(id='b', hold_id='other', previous_id='a'),
    dict(id='b', hold_id='hold', previous_id='stale'),
    dict(id='a', hold_id='hold', finish_wait=True),
])
def test_escort_wait_rejects_stale_or_cancelled_followup(worker, update):
    worker.last_control['guest_escort'] = update
    assert worker._next_guest_escort(dict(id='a', hold_id='hold', arrival_wait_sec=5)) is None


def test_temporary_pose_loss_cannot_advance_or_extend_the_path(worker):
    enable_drawn_mode(worker)
    worker._route_robot_xy.return_value = (1, 1)
    worker._send_follow_path = Mock(return_value=NS(done=lambda: False))
    worker._advance_route_progress = Mock()

    def unconfirmed_pose():
        worker.clock.value += .25
        if worker.clock.value > 102:
            raise worker.cancel_exception()
        worker._route_robot_xy.return_value = (1, 1 + (worker.clock.value - 100))
        return 'Pending LiDAR confirmation'

    worker.spin_checked.side_effect = unconfirmed_pose
    with pytest.raises(worker.cancel_exception):
        worker.run_route(route_steps(), 3)
    worker._advance_route_progress.assert_not_called()
    worker._send_follow_path.assert_called_once()


def test_deviation_recovers_on_the_correct_leg_without_replaying_steps(worker, monkeypatch):
    enable_drawn_mode(worker)
    monkeypatch.setattr(workflow_guest_hold, 'time', worker.execute.__globals__['time'])
    steps = route_steps()
    steps[-1]['params'].update(target_x=1, target_y=1)  # out and back
    worker.plan.update(map_id='room', steps=steps, config={'repeat_mode': 'COUNT', 'repeat_count': 1})
    worker.follow_client = NS(server_is_ready=lambda: True)
    worker.readiness = ReadinessDebouncer()
    worker.health = {}
    worker.localization = dict(map='room', state='LOCALIZED', motion_allowed=True, auto_relocalize=True)
    worker.loc_at = worker.clock.value
    robot = [1., 1.]
    worker._route_robot_xy = lambda: tuple(robot)
    paths = []
    events = []
    worker.emit.side_effect = lambda kind, *args: events.append((kind, worker.index))
    worker.relocalize_pub = NS(publish=Mock())

    def send(path, deadline):
        paths.append((path[0][:2], path[-1][:2]))
        if len(paths) == 1:
            worker.goal = worker.handle
            robot[:] = [1.6, 1.65]
            return NS(done=lambda: False)
        assert worker.localization['motion_allowed']
        remaining = iter(path)

        def done():
            robot[:] = next(remaining, path[-1])[:2]
            return tuple(robot) == path[-1][:2]
        return NS(done=done, result=lambda: NS(status=4))

    def recover():
        worker.clock.value += 0.25
        worker.loc_at = worker.costmap_at = worker.clock.value
        if worker.handle.cancel_goal_async.called and worker.clock.value >= 104:
            worker.localization.update(state='LOCALIZED', relocalizing=False, motion_allowed=True)
            worker.reason.return_value = None
        else:
            worker.localization.update(state='LOCALIZING', relocalizing=True, motion_allowed=False)
            worker.reason.return_value = 'Đang tự định vị.'

    def approach(target, deadline):
        assert worker.localization['motion_allowed']
        robot[:] = [target['target_x'], target['target_y']]

    worker._approach_route_entry = Mock(side_effect=approach)
    worker._send_follow_path = send
    worker.spin_idle = recover
    worker.execute()
    worker.relocalize_pub.publish.assert_called_once()
    assert json.loads(worker.relocalize_pub.publish.call_args.args[0].data) == {
        'map': 'room', 'trigger': 'route_deviation', 'allow_motion': False,
    }
    assert worker._approach_route_entry.call_count == 1
    assert paths == [((1, 1), (2, 1)), ((1.6, 1), (2, 1)), ((2, 1), (1, 1))]
    assert steps[0]['params']['target_x'] == 1
    assert [i for kind, i in events if kind == 'STEP_COMPLETED'] == [0, 1, 2]
    assert events[-1][0] == 'COMPLETED'


@pytest.mark.parametrize('stop', ['operator', 'manual', 'encoder', 'wrong_map', 'ambiguous', 'stale'])
def test_relocalization_hold_never_restarts_after_stop_or_invalid_state(worker, monkeypatch, stop):
    monkeypatch.setattr(workflow_guest_hold, 'time', worker.execute.__globals__['time'])
    worker.plan['map_id'] = 'room'
    worker.health = {}
    worker.localization = dict(map='room', state='LOCALIZING', relocalizing=True, motion_allowed=False)
    worker.health_at = worker.loc_at = worker.clock.value
    worker.reason = type(worker).reason.__get__(worker)
    worker._wait_navigation_ready = Mock()

    def interrupt():
        worker.clock.value += 0.5
        if stop == 'operator':
            worker.on_nav_cancel(None)
        if stop == 'manual':
            worker.on_manual_command(NS(linear=NS(x=.1), angular=NS(z=0)))
        if stop == 'encoder':
            worker.health['encoder_fault'] = 'encoder'
        if stop == 'wrong_map':
            worker.localization.update(map='other')
        if stop == 'ambiguous':
            worker.localization.update(state='UNLOCALIZED', relocalizing=False)
    worker.spin_idle = interrupt
    action = Mock(side_effect=LocalizationHold('Lost'))
    with pytest.raises(worker.cancel_exception if stop in ('operator', 'manual') else RuntimeError):
        worker.run_guarded(action)
    action.assert_called_once()
    worker._wait_navigation_ready.assert_not_called()
    assert not worker.relocalizing_hold


def test_deviation_does_not_reuse_an_unacknowledged_localized_heartbeat(worker, monkeypatch):
    monkeypatch.setattr(workflow_guest_hold, 'time', worker.execute.__globals__['time'])
    worker.plan['map_id'] = 'room'
    worker.loc_at = worker.clock.value
    worker.localization = dict(map='room', state='LOCALIZED', motion_allowed=True, auto_relocalize=True)
    worker.relocalize_pub = NS(publish=Mock())
    with pytest.raises(RuntimeError, match='Chưa nhận được xác nhận'):
        worker._request_route_relocalization()
    worker.stop_pub.publish.assert_called_once()
    worker.relocalize_pub.publish.assert_called_once()


def test_cancel_acknowledgement_alone_cannot_start_a_replacement_goal(worker, monkeypatch):
    monkeypatch.setattr(workflow_guest_hold, 'time', worker.execute.__globals__['time'])
    worker.goal = worker.handle
    worker.handle.get_result_async.return_value = NS(done=lambda: False)
    worker._wait_navigation_ready = Mock()
    action = Mock(side_effect=LocalizationHold('Lost'))
    with pytest.raises(RuntimeError, match='Nav2 chưa xác nhận'):
        worker.run_guarded(action)
    worker.handle.cancel_goal_async.assert_called_once()
    action.assert_called_once()
    worker._wait_navigation_ready.assert_not_called()


def test_spin_checked_tolerates_brief_readiness_loss_but_aborts_persistent(worker):
    from workflow_navigation_logic import ReadinessDebouncer
    worker.readiness = ReadinessDebouncer(grace_sec=2.0)
    worker.get_logger = lambda: Mock()
    spin_checked = type(worker).spin_checked
    worker.reason = Mock(return_value='Dữ liệu encoder đã cũ.')
    for _ in range(15):  # 1.5 s of stale encoder: the long route keeps going
        spin_checked(worker)
    worker.reason.return_value = None
    spin_checked(worker)
    worker.reason.return_value = 'Dữ liệu encoder đã cũ.'
    with pytest.raises(RuntimeError, match='encoder'):
        for _ in range(25):
            spin_checked(worker)
