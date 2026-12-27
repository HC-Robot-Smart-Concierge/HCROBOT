"""Regression checks for continuous-route cancellation and its actual BT configuration."""
import ast
import json
import math
from pathlib import Path
import sys
from types import SimpleNamespace as NS
from unittest.mock import Mock
import xml.etree.ElementTree as ET

import yaml

CONFIG = Path(__file__).resolve().parents[1] / 'ros2_configs'
sys.path.insert(0, str(CONFIG))
from localization_logic import InPlaceTurnMonitor, LocalizationStateMachine, LOCALIZED, LOCALIZING, LOST, UNLOCALIZED


def load_method(file, class_name, name, **environment):
    tree = ast.parse((CONFIG / file).read_text(encoding='utf-8'))
    cls = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == class_name)
    fn = next(n for n in cls.body if isinstance(n, ast.FunctionDef) and n.name == name)
    exec(compile(ast.Module(body=[fn], type_ignores=[]), file, 'exec'), environment)
    return environment[name]


def test_manual_stop_cancels_routes_endpoints_and_escape_actions():
    cancel = load_method('lidar_ws_to_ros2.py', 'LidarWsToRos2Bridge', 'on_nav_cancel', CancelGoal=NS(Request=object))
    node = NS(nav_cancel_client=Mock(), route_cancel_client=Mock(), follow_cancel_client=Mock(),
              backup_cancel_client=Mock(), spin_cancel_client=Mock(),
              get_logger=Mock(), _send_motion=Mock())
    cancel(node)
    node.nav_cancel_client.call_async.assert_called_once()
    node.route_cancel_client.call_async.assert_called_once()
    node.follow_cancel_client.call_async.assert_called_once()
    node.backup_cancel_client.call_async.assert_called_once()
    node.spin_cancel_client.call_async.assert_called_once()
    node._send_motion.assert_called_once_with('stop')
    assert node.current_vx == node.current_wz == 0


def test_real_robot_never_probes_even_with_legacy_allow_motion_true():
    start = load_method('localization_manager.py', 'LocalizationManager', '_start_relocalize')
    request = load_method('localization_manager.py', 'LocalizationManager', '_on_relocalize_cmd',
                          time=NS(monotonic=lambda: 10), json=json)
    node = Mock(sm=LocalizationStateMachine(), get_parameter=lambda key: NS(value=False))
    node._start_relocalize = start.__get__(node)
    for data in ('{"allow_motion":true}', '{}', '{'):
        request(node, NS(data=data))
        assert node.reloc_allow_motion is False
        assert node.reloc_phase == 'SETTLE'
        node._stop_motion.assert_called()


def test_excessive_rotation_latches_stop_even_when_scan_still_matches():
    odom = load_method('localization_manager.py', 'LocalizationManager', '_on_odom',
                       time=NS(monotonic=lambda: 10), _yaw=lambda yaw: yaw, LOCALIZED=LOCALIZED)
    node = NS(sm=LocalizationStateMachine(), active_goals=1, turn_monitor=InPlaceTurnMonitor(),
              _stop_motion=Mock(), _publish_state=Mock(), _cancel_goals=Mock())
    node.sm.state = LOCALIZED
    def move(x, yaw):
        pose = NS(position=NS(x=x, y=0.), orientation=math.radians(yaw))
        odom(node, NS(pose=NS(pose=pose)))
    for yaw in (175, -175, -85, -5):  # wraparound and a full U-turn
        move(0, yaw)
    assert node.sm.state == LOCALIZED
    for yaw in (-5, -85, -5, -65):  # translation resets budget, reversals do not
        move(.2, yaw)
    node._stop_motion.assert_called_once()
    node._cancel_goals.assert_called_once()
    node._publish_state.assert_called_once()
    assert node.sm.state == UNLOCALIZED
    node.sm.update(20., True, '', NS(score=1., weak_sector=1.), .05, .05)
    assert node.sm.should_cancel_goals()


def test_turn_recovery_waits_for_amcl_and_a_new_stationary_scan_before_matching():
    def method(name, **kwargs):
        return load_method('localization_manager.py', 'LocalizationManager', name,
                           LOCALIZED=LOCALIZED, **kwargs)

    node = Mock(sm=LocalizationStateMachine(), active_goals=1, turn_monitor=InPlaceTurnMonitor(),
                auto_relocalize=True, get_parameter=lambda _: NS(value=False), scan_at=9.9)
    node._start_relocalize = method('_start_relocalize').__get__(node)
    odom = method('_on_odom', time=NS(monotonic=lambda: 10), _yaw=lambda angle: angle)
    step = method('_step_relocalize_pipeline', SETTLE_SEC=.6, MAX_RELOC_SEC=26.)
    node.sm.state = LOCALIZED
    node._amcl_is_active.side_effect = [False, True, True]
    node._inputs.return_value = (True, '')
    for deg in (0, 85, 170, 230):
        pose = NS(position=NS(x=0., y=0.), orientation=math.radians(deg))
        odom(node, NS(pose=NS(pose=pose)))
    assert node.sm.state == LOCALIZING and node.sm.source == 'auto_relocalize_turn'
    assert node.reloc_phase == 'SETTLE' and not node.reloc_allow_motion
    node._cancel_goals.assert_called_once()
    step(node, 10.2)
    step(node, 10.8)
    node._start_global_scan_job.assert_not_called()
    node.scan_at = 10.9
    step(node, 11.)
    node._start_global_scan_job.assert_called_once_with(11.)


def test_recovery_retries_after_sensor_dropout_even_if_the_old_tf_is_missing():
    tick = load_method('localization_manager.py', 'LocalizationManager', '_tick',
                       time=NS(monotonic=lambda: 20.), LOCALIZED=LOCALIZED, LOST=LOST, UNLOCALIZED=UNLOCALIZED)
    node = Mock(sm=LocalizationStateMachine(), auto_relocalize=True, auto_active_motion=False,
                reloc_phase='', pending_source=None, match_failure_reason='no TF')
    node.sm.state = LOST
    node._sigmas.return_value = (.1, .1)
    node._compute_match.return_value = None
    node._inputs.side_effect = [(False, 'no scan'), (True, '')]
    tick(node)
    node._start_relocalize.assert_not_called()
    tick(node)
    node._start_relocalize.assert_called_once_with(20., trigger='auto_relocalize_lost', allow_motion=False)


def test_previous_amcl_cannot_complete_a_pending_or_ambiguous_global_search():
    tick = load_method('localization_manager.py', 'LocalizationManager', '_tick',
                       time=NS(monotonic=lambda: 20.), LOCALIZED=LOCALIZED, LOST=LOST, UNLOCALIZED=UNLOCALIZED)
    ambiguous = load_method('localization_manager.py', 'LocalizationManager', '_finish_ambiguous')
    node = Mock(sm=LocalizationStateMachine(confirm_sec=0), reloc_phase='SCANNING', pending_source=None,
                reloc_candidates=('a', 'b'))
    node.sm.on_global_relocalize(18.)
    node._inputs.return_value = (True, '')
    node._sigmas.return_value = (.1, .1)
    node._compute_match.return_value = NS(score=1., weak_sector=1.)
    tick(node)
    assert node.sm.state == LOCALIZING
    ambiguous(node, 'Choose a position')
    node.sm.update(21., True, '', node._compute_match(), .1, .1)
    assert node.sm.state == UNLOCALIZED and node.sm.should_cancel_goals()
    assert node.reloc_candidates == ('a', 'b')


def test_motion_permit_expires_before_localization_loss_confirmation():
    publish = load_method('localization_manager.py', 'LocalizationManager', '_publish_state',
                          time=NS(monotonic=lambda: 10.), String=NS, json=json,
                          LOCALIZED=LOCALIZED, LOCALIZING='LOCALIZING')
    node = NS(sm=LocalizationStateMachine(), _sigmas=lambda: (.1, .1), reloc_phase='',
              match=NS(score=.68, weak_sector=.5, beams=130), scan_at=9.8, odom_at=9.9,
              matched_scan_stamp_ns=9_700_000_000,
              state_pub=Mock(), map_name='map_cdx2', auto_relocalize=True,
              _lookup=Mock(return_value=(1.0, 2.0, .25)),
              match_failure_reason='', reloc_candidates=[])
    node.sm.state = LOCALIZED
    def decision():
        publish(node)
        state = json.loads(node.state_pub.publish.call_args.args[0].data)
        assert state['matched_scan_stamp_ns'] == node.matched_scan_stamp_ns
        return state['motion_allowed']
    assert decision()
    node._lookup.assert_called_once_with("base_link")
    assert json.loads(node.state_pub.publish.call_args.args[0].data)["pose"] == [1.0, 2.0, .25]
    node.match.score = .17
    assert not decision()
    node.match.score = .68
    node.scan_at = 8.
    assert not decision()
    node.scan_at = 9.9
    node.reloc_phase = 'SETTLE'
    assert not decision()


def test_localization_gate_keeps_route_active_when_pose_action_is_idle():
    status = load_method('localization_manager.py', 'LocalizationManager', '_on_goal_status', ACTIVE_GOAL=(1, 2))
    node = NS(active_goals_by_action={}, active_goals=0, _gate_goals=Mock())
    status(node, NS(status_list=[NS(status=2)]), 'route')
    status(node, NS(status_list=[]))
    assert node.active_goals == 1
    node._gate_goals.assert_called()


def test_lost_localization_cancels_both_action_types_and_brakes():
    cancel = load_method('localization_manager.py', 'LocalizationManager', '_cancel_goals',
                         time=NS(monotonic=lambda: 10), CancelGoal=NS(Request=object), Empty=object)
    node = NS(last_cancel=0, get_logger=Mock(), cancel_client=Mock(), route_cancel_client=Mock(), stop_pub=Mock())
    cancel(node, 'mất định vị')
    node.cancel_client.call_async.assert_called_once()
    node.route_cancel_client.call_async.assert_called_once()
    node.stop_pub.publish.assert_called_once()


def test_route_bt_passes_intermediates_without_single_pose_actions_or_spin_recovery():
    tree = ET.parse(CONFIG / 'nav2' / 'physical_route.xml')
    assert len(tree.findall('.//ComputePathThroughPoses')) == 1
    assert not tree.findall('.//ComputePathToPose')
    assert not tree.findall('.//Spin')
    assert tree.find('.//RemovePassedGoals').attrib['radius'] == '0.25'
    assert tree.find('.//FollowPath').attrib['path'] == '{path}'
    for clear in tree.findall('.//ClearEntireCostmap'):
        service = clear.attrib['service_name']
        if service.startswith('local_costmap/'):
            assert service == 'local_costmap/clear_entirely_local_costmap'
        else:
            assert service == 'global_costmap/clear_entirely_global_costmap'


def test_physical_endpoints_finish_on_position_without_a_final_turn():
    def load(name):
        return yaml.safe_load((CONFIG / 'nav2' / name).read_text(encoding='utf-8'))

    base = load('nav2_params.yaml')['controller_server']['ros__parameters']
    physical = load('physical_navigation_overrides.yaml')
    controllers = physical['controller_server']['ros__parameters']
    checker = controllers['goal_checker']
    assert base['goal_checker_plugins'] == ['goal_checker']
    assert checker['plugin'] == 'nav2_controller::PositionGoalChecker'
    assert checker['xy_goal_tolerance'] == base['FollowPath']['xy_goal_tolerance'] == .25
    assert controllers['FollowPath']['rotate_to_goal_heading'] is False
    assert base['FollowDrawnPath']['use_rotate_to_heading'] is True  # still turn to follow the line
    planner = physical['planner_server']['ros__parameters']['GridBased']
    assert planner['use_final_approach_orientation'] is True
    assert 0 <= planner['tolerance'] <= .05 and not planner['allow_unknown']

    # Gazebo inherits the physical overrides before its own file is loaded.
    sim = load('sim_navigation_overrides.yaml')
    assert sim['controller_server']['ros__parameters']['goal_checker']['plugin'] == base['goal_checker']['plugin']
    assert sim['planner_server']['ros__parameters']['GridBased']['use_final_approach_orientation'] is False


def test_straight_controller_changes_only_lookahead_and_keeps_physical_limits():
    def controllers(name):
        doc = yaml.safe_load((CONFIG / 'nav2' / name).read_text(encoding='utf-8'))
        return doc['controller_server']['ros__parameters']

    base = controllers('nav2_params.yaml')
    physical = controllers('physical_navigation_overrides.yaml')
    assert physical['controller_plugins'] == [*base['controller_plugins'], 'FollowDrawnStraight']
    usual = {**base['FollowDrawnPath'], **physical['FollowDrawnPath']}
    assert physical['FollowDrawnStraight'] == dict(usual, lookahead_dist=.42,
                                                  min_lookahead_dist=.42, max_lookahead_dist=.42)
    sim = controllers('sim_navigation_overrides.yaml')
    assert sim['FollowDrawnStraight']['rotate_to_heading_angular_vel'] == sim['FollowDrawnPath']['rotate_to_heading_angular_vel']


def test_backup_reports_collision_and_stops_the_escape():
    backup = NS(Goal=lambda: NS(target=NS(), time_allowance=NS()), Result=NS(COLLISION_AHEAD=714))
    status = NS(STATUS_SUCCEEDED=4, STATUS_CANCELED=5)
    run_action = load_method('workflow_executor.py', 'Executor', '_run_escape_action',
                             BackUp=backup, GoalStatus=status, time=NS(monotonic=lambda: 10))
    back_up = load_method('workflow_executor.py', 'Executor', '_back_up_for_escape', BackUp=backup)
    handle = NS(accepted=True, goal_id=NS(uuid=bytes(16)), get_result_async=Mock())
    result = NS(status=6, result=NS(error_code=714, error_msg='Collision Ahead'))
    node = NS(spin_checked=Mock(return_value=False), active_goals=0, costmap=object(), costmap_at=10,
              goal=None, backup_client=Mock(), finished_goal_ids=set(), emit=Mock(), _refresh_active_goals=Mock(),
              future_result=Mock(side_effect=[handle, result]))
    node._run_escape_action = lambda client, goal: run_action(node, client, goal)

    assert back_up(node, .15) is False
    node.backup_client.send_goal_async.assert_called_once()
    assert node.goal is None
    node.emit.assert_called_once()
    assert 'vùng thân xe quét khi lùi' in node.emit.call_args.args[1]
