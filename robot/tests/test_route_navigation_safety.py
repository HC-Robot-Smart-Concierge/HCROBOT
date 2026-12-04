"""Regression checks for continuous-route cancellation and its actual BT configuration."""
import ast
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import Mock
import xml.etree.ElementTree as ET

CONFIG = Path(__file__).resolve().parents[1] / 'ros2_configs'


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
              get_logger=Mock(), _send_udp_to_pi5=Mock())
    cancel(node)
    node.nav_cancel_client.call_async.assert_called_once()
    node.route_cancel_client.call_async.assert_called_once()
    node.follow_cancel_client.call_async.assert_called_once()
    node.backup_cancel_client.call_async.assert_called_once()
    node.spin_cancel_client.call_async.assert_called_once()
    node._send_udp_to_pi5.assert_called_once_with('stop')
    assert node.current_vx == node.current_wz == 0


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
