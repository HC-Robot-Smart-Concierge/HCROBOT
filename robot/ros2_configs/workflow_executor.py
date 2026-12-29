#!/usr/bin/env python3
"""Execute one validated workflow snapshot using correlated Nav2 action results.

Backend renews a 10 s lease in a control file. A recoverable localization
loss pauses the current step. Cancellation and failed recovery end the run.
"""
import json
import math
import os
from pathlib import Path
import signal
import sys
import time

import rclpy
from rclpy.node import Node
from rclpy.action import ActionClient
from rclpy.qos import QoSProfile, DurabilityPolicy, ReliabilityPolicy
from action_msgs.msg import GoalStatus, GoalStatusArray
from nav2_msgs.action import BackUp, FollowPath, NavigateToPose, NavigateThroughPoses, Spin
from geometry_msgs.msg import PoseStamped, Twist
from nav_msgs.msg import OccupancyGrid, Path as RosPath
from std_msgs.msg import Empty, String
from tf2_ros import Buffer, TransformListener
from drawn_route import (
    WINDOW_HANDOFF_M, advance, arc_lengths, densify, reached_end, straight_span,
    tracking_window_end, turnaround_indices,
)
from workflow_battery import BatteryBranchMixin, LowBattery, battery_presentation_duration, nearest_charger
from workflow_guest_hold import GuestHoldMixin
from workflow_obstacle_detour import ObstacleDetourMixin
from workflow_navigation_logic import (
    ReadinessDebouncer, readiness_reason, goal_cell_allowed, route_segment_end, route_pose_targets, route_window_end,
    route_rejoin_xy,
    WAITABLE_PATH_HEALTH_REASONS, WORKFLOW_READINESS_GRACE_SEC,
)

# 'drawn' (default): track exactly the polyline the admin drew, controller only, wait on
# obstacles. 'planner': the previous NavigateThroughPoses behaviour (Nav2 picks the path).
ROUTE_MODE = os.getenv('HCROBOT_ROUTE_MODE', 'drawn').strip().lower()
ROUTE_ENTRY_TOLERANCE_M = 0.25  # matches the NavigateToPose goal checker's XY tolerance
ROUTE_ENTRY_SETTLE_SECONDS = 1.5
# Regulated Pure Pursuit, defined in nav2_params.yaml for drawn routes only.
DRAWN_ROUTE_CONTROLLER = os.getenv('HCROBOT_DRAWN_ROUTE_CONTROLLER', 'FollowDrawnPath')
STRAIGHT_CONTROLLER = 'FollowDrawnStraight'
INVALID_CONTROLLER = FollowPath.Result.INVALID_CONTROLLER
NO_VALID_CONTROL = FollowPath.Result.NO_VALID_CONTROL
FAILED_TO_MAKE_PROGRESS = FollowPath.Result.FAILED_TO_MAKE_PROGRESS
MAX_ABORTS_WITHOUT_PROGRESS = 3
ROUTE_RESUMED_DISTANCE_M = 0.06


class RunCancelled(Exception):
    pass


class Executor(GuestHoldMixin, ObstacleDetourMixin, BatteryBranchMixin, Node):
    def __init__(self, plan, control, events):
        super().__init__('workflow_executor')
        self.plan, self.control = plan, control
        self.setup_guest_hold(plan)
        self.setup_battery_branch(plan)
        self.events = open(events, 'a', encoding='utf-8')
        self.localization, self.health = {}, {}
        self.loc_at = self.health_at = self.costmap_at = 0
        # Lỗi encoder/định vị thoáng qua (hoặc roaming AP Wi-Fi trường 2-4s) không hủy cả tuyến dài.
        self.readiness = ReadinessDebouncer(grace_sec=WORKFLOW_READINESS_GRACE_SEC)
        self.costmap = None
        self.goal = None
        self.goal_future = None
        self.active_goals = 0
        self.statuses = []
        self.statuses_by_action = {}
        self.route_context = None
        self.straight_controller_enabled = DRAWN_ROUTE_CONTROLLER == 'FollowDrawnPath'
        self.follow_controller = DRAWN_ROUTE_CONTROLLER
        self.route_sequence = 0
        self.finished_goal_ids = set()
        self.interrupted = False
        self.route_collision_waiting = False
        self.round = self.index = 0
        self.escort_navigation_file = control.with_suffix('.navigation.json')
        self.escort_navigation = None
        latched = QoSProfile(depth=1, reliability=ReliabilityPolicy.RELIABLE,
                            durability=DurabilityPolicy.TRANSIENT_LOCAL)
        live = QoSProfile(depth=1, reliability=ReliabilityPolicy.RELIABLE,
                          durability=DurabilityPolicy.VOLATILE)
        # As with the scheduler probe, use only new localization heartbeats.
        self.create_subscription(String, '/localization/state', self.on_localization, live)
        self.create_subscription(String, '/robot/sensor_health', self.on_health, 10)
        self.create_subscription(OccupancyGrid, '/global_costmap/costmap', self.on_costmap, latched)
        self.create_subscription(RosPath, '/plan', self.on_escort_plan, live)
        self.create_subscription(GoalStatusArray, '/navigate_to_pose/_action/status', self.on_status, latched)
        self.create_subscription(GoalStatusArray, '/navigate_through_poses/_action/status',
                                 lambda msg: self.on_status(msg, 'route'), latched)
        self.create_subscription(GoalStatusArray, '/backup/_action/status',
                                 lambda msg: self.on_status(msg, 'backup'), latched)
        self.create_subscription(GoalStatusArray, '/spin/_action/status',
                                 lambda msg: self.on_status(msg, 'spin'), latched)
        self.create_subscription(GoalStatusArray, '/follow_path/_action/status',
                                 lambda msg: self.on_status(msg, 'follow'), latched)
        if self.face_enabled:
            self.create_subscription(String, '/robot/person_detections', self.on_person_detections, 10)
        self.sonar_keepalive_pub = self.create_publisher(Empty, '/robot/sonar_keepalive', 10)
        self.stop_pub = self.create_publisher(Empty, '/robot/nav_pause', 10)
        self.relocalize_pub = self.create_publisher(String, '/localization/relocalize_cmd', 10)
        self.create_subscription(Empty, '/robot/nav_cancel', self.on_nav_cancel, 10)
        self.create_subscription(Twist, '/robot/manual_cmd_vel', self.on_manual_command, 10)
        self.client = ActionClient(self, NavigateToPose, '/navigate_to_pose')
        self.route_client = ActionClient(self, NavigateThroughPoses, '/navigate_through_poses')
        self.follow_client = ActionClient(self, FollowPath, '/follow_path')
        self.backup_client = ActionClient(self, BackUp, '/backup')
        self.spin_client = ActionClient(self, Spin, '/spin')
        self.tf_buffer = Buffer()
        self.tf_listener = TransformListener(self.tf_buffer, self)
        signal.signal(signal.SIGTERM, lambda *_: setattr(self, 'interrupted', True))
        signal.signal(signal.SIGINT, lambda *_: setattr(self, 'interrupted', True))

    def on_nav_cancel(self, _msg):
        # Explicit stops apply even between goals and during relocalization.
        self.interrupted = True

    def on_manual_command(self, msg):
        if abs(msg.linear.x) > 0.001 or abs(msg.angular.z) > 0.001:
            self.interrupted = True

    def on_status(self, msg, action='pose'):
        if not hasattr(self, 'statuses_by_action'):
            self.statuses_by_action = {}
        self.statuses_by_action[action] = msg.status_list
        self.statuses = [status for values in self.statuses_by_action.values() for status in values]
        self._refresh_active_goals()

    def _refresh_active_goals(self):
        self.active_goals = sum(s.status in (1, 2, 3) and bytes(s.goal_info.goal_id.uuid) not in self.finished_goal_ids
                                for s in self.statuses)

    def on_localization(self, msg):
        try:
            state = json.loads(msg.data)
        except ValueError:
            return
        if isinstance(state, dict):
            self.localization = state
            self.loc_at = time.monotonic()

    def on_health(self, msg):
        try:
            self.health = json.loads(msg.data)
            self.health_at = time.monotonic()
        except ValueError:
            pass

    def on_costmap(self, msg):
        if msg.header.frame_id.lstrip('/') == 'map':
            self.costmap, self.costmap_at = msg, time.monotonic()

    def on_escort_plan(self, msg):
        navigation = self.escort_navigation
        if not navigation or msg.header.frame_id.lstrip('/') != 'map' or not msg.poses:
            return
        endpoint = msg.poses[-1].pose.position
        if math.dist((endpoint.x, endpoint.y), navigation['target']) > 0.5:
            return
        stride = max(3, math.ceil((len(msg.poses) - 1) / 159))
        positions = [pose.pose.position for pose in msg.poses[:-1:stride]] + [endpoint]
        if all(math.isfinite(p.x) and math.isfinite(p.y) for p in positions):
            navigation['path'] = [[p.x, p.y] for p in positions]

    def sample_escort_navigation(self):
        navigation = self.escort_navigation
        if not navigation:
            return
        now = time.monotonic()
        if now - navigation['sampled_at'] < 0.5:
            return
        navigation['sampled_at'] = now
        try:
            position = self._route_robot_xy()
        except RuntimeError:
            position = None
        snapshot = {**navigation, 'position': position, 'at': time.time()}
        snapshot.pop('sampled_at')
        temporary = self.escort_navigation_file.with_suffix('.tmp')
        try:
            temporary.write_text(json.dumps(snapshot, allow_nan=False), encoding='utf-8')
            temporary.replace(self.escort_navigation_file)
        except (OSError, ValueError):
            # Display telemetry must not interrupt navigation.
            pass

    def emit(self, kind, message=None, **details):
        self.events.write(json.dumps(dict(type=kind, message=message, step_index=self.index,
                                         round_index=self.round, at=time.time(), **details), ensure_ascii=False) + '\n')
        self.events.flush()

    def check_control(self):
        deadline = self.plan.get('schedule_end_at')
        if deadline is not None and time.time() >= deadline:
            raise RunCancelled('Đã đến giờ kết thúc theo lịch.')
        if self.interrupted:
            raise RunCancelled('Đã nhận yêu cầu dừng.')
        try:
            control = json.loads(self.control.read_text(encoding='utf-8'))
        except (OSError, ValueError) as exc:
            raise RuntimeError('Mất kênh điều khiển backend.') from exc
        self.last_control = control
        if control.get('cancel'):
            if control.get('stop_reason'):
                raise RuntimeError(control['stop_reason'])
            raise RunCancelled('Admin đã dừng lượt chạy.')
        if control.get('expires_at', 0) < time.time():
            raise RuntimeError('Quá hạn tín hiệu duy trì lượt chạy (lease): backend chưa gia hạn kịp.')
        self.check_escort_cancel()

    def reason(self):
        return readiness_reason(self.localization, self.loc_at, self.health, self.health_at,
                                self.plan['map_id'], time.monotonic())

    def spin_idle(self):
        rclpy.spin_once(self, timeout_sec=0.1)

    def spin_checked(self, *, waiting_for_path=False):
        rclpy.spin_once(self, timeout_sec=0.1)
        self.check_control()
        self.check_battery()
        self.check_guest_interrupt()
        if getattr(self, "route_mirror", None):
            self.route_mirror.tick()
        raw = self.reason()
        if raw and getattr(self, '_is_relocalizing', None) and self._is_relocalizing():
            self._raise_localization_hold(raw)
        if waiting_for_path and raw in WAITABLE_PATH_HEALTH_REASONS:
            self.readiness.update(None, time.monotonic())
            return raw
        if raw and self.readiness.since is None:
            self.get_logger().warn(
                f'Xe tạm chưa sẵn sàng: {raw} (chờ tối đa {self.readiness.grace_sec:.0f} s rồi mới hủy lượt)')
        reason = self.readiness.update(raw, time.monotonic())
        if reason:
            raise RuntimeError(reason)
        if not raw:
            self.sample_escort_navigation()
        return raw

    def wait(self, seconds):
        until = time.monotonic() + seconds
        while time.monotonic() < until:
            self.spin_checked()

    def future_result(self, future, deadline):
        while not future.done():
            self.spin_checked()
            if time.monotonic() >= deadline:
                raise TimeoutError('Quá thời gian chờ Nav2.')
        return future.result()

    def _required_navigation_clients(self):
        clients = {}
        for step in self.plan['steps']:
            if step['type'] != 'MOVE':
                continue
            params = step.get('params') or {}
            if (params.get('source_route_step_id') or params.get('source_route_id')) and ROUTE_MODE == 'drawn':
                clients['/follow_path'] = self.follow_client
                clients['/navigate_to_pose'] = self.client  # plan the approach to the first point
            elif params.get('source_route_step_id') or params.get('source_route_id'):
                clients['/navigate_through_poses'] = self.route_client
            else:
                clients['/navigate_to_pose'] = self.client
        return clients

    def _wait_navigation_ready(self, timeout_sec=15.0):
        """ROS discovers each action independently; wait for those used by this plan."""
        clients = self._required_navigation_clients()
        deadline = time.monotonic() + timeout_sec
        while True:
            rclpy.spin_once(self, timeout_sec=0.1)
            self.check_control()
            self.check_battery()
            reason = self.reason()
            unavailable = [name for name, client in clients.items() if not client.server_is_ready()]
            if not reason and unavailable:
                reason = f"Chưa kết nối được Nav2 {', '.join(unavailable)}."
            if not reason and (self.costmap is None or time.monotonic() - self.costmap_at > 3):
                reason = 'Chưa có costmap Nav2 mới.'
            if not reason and ('/navigate_through_poses' in clients or '/follow_path' in clients):
                try:
                    self._route_robot_xy()
                except RuntimeError as exc:
                    reason = str(exc)
            if not reason:
                return
            if time.monotonic() >= deadline:
                raise RuntimeError(f'Chưa thể bắt đầu sau {timeout_sec:.0f} giây: {reason}')

    def move(self, params):
        run_id = self.control.name.removesuffix('.control.json')
        returning = self.escort_return_id
        escort_id = returning or self.escort_cancellable or (run_id if run_id.startswith('GUIDE-') else None)
        if not escort_id:
            return self._move_to_pose(params)
        self.escort_navigation = {
            'escort_id': escort_id, 'map_id': self.plan['map_id'],
            'leg': 'returning' if returning else 'outbound',
            'target': [params['target_x'], params['target_y']], 'path': [], 'sampled_at': float('-inf'),
        }
        try:
            return self._move_to_pose(params)
        finally:
            self.escort_navigation = None

    def _move_to_pose(self, params):
        if self.active_goals:
            raise RuntimeError('Nav2 đang có goal khác; không ghi đè nhiệm vụ đang chạy.')
        if self.costmap is None or time.monotonic() - self.costmap_at > 3:
            raise RuntimeError('Chưa có costmap Nav2 mới.')
        if not goal_cell_allowed(self.costmap, params['target_x'], params['target_y']):
            raise RuntimeError('Điểm đến ngoài map, chưa biết hoặc nằm trong vật cản/vùng cấm.')
        goal = NavigateToPose.Goal()
        goal.pose.header.frame_id = 'map'
        goal.pose.header.stamp = self.get_clock().now().to_msg()
        goal.pose.pose.position.x = float(params['target_x'])
        goal.pose.pose.position.y = float(params['target_y'])
        yaw = float(params.get('target_yaw', 0))
        goal.pose.pose.orientation.z = math.sin(yaw / 2)
        goal.pose.pose.orientation.w = math.cos(yaw / 2)
        deadline = time.monotonic() + params.get('timeout_sec', 120)
        self.goal_future = self.client.send_goal_async(goal)
        self.goal = self.future_result(self.goal_future, deadline)
        if not self.goal.accepted:
            self.goal = self.goal_future = None
            raise RuntimeError('Nav2 từ chối goal.')
        result = self.future_result(self.goal.get_result_async(), deadline)
        if result.status == getattr(GoalStatus, 'STATUS_CANCELED', 5):
            if getattr(self, '_is_relocalizing', None) and self._is_relocalizing(settle_sec=0.25):
                self._raise_localization_hold(
                    (self.localization or {}).get('reason') or 'Mất định vị khi đang di chuyển tới điểm đích'
                )
        if result.status != GoalStatus.STATUS_SUCCEEDED:
            detail = getattr(getattr(result, 'result', None), 'error_msg', '')
            raise RuntimeError(f'Nav2 không hoàn thành goal (status={result.status}). {detail}'.strip())
        self.finished_goal_ids.add(bytes(self.goal.goal_id.uuid))
        self._refresh_active_goals()
        self.goal = self.goal_future = None
        # Drain the action status update before the next step's busy check.
        for _ in range(5):
            self.spin_checked()

    def _on_route_feedback(self, msg, sequence):
        context = self.route_context
        if context is None or context['sequence'] != sequence:
            return
        remaining = msg.feedback.number_of_poses_remaining
        count = context['window_end'] - context['window_start']
        if not 0 <= remaining <= count:
            return
        # Feedback can confirm intermediate passage, never final success.
        passed = context['window_start'] + min(count - remaining, count - 1)
        self._advance_route_progress(passed)
        if context['window_end'] < len(context['steps']) and remaining <= 1:
            position = msg.feedback.current_pose.pose.position
            end = route_window_end(context['targets'], passed, (position.x, position.y))
            if end > context['window_end']:
                context['extension'] = (passed, end)

    def _advance_route_progress(self, passed):
        context = self.route_context
        passed = min(passed, len(context['steps']) - 1)
        while context['completed'] < passed:
            self.index = context['start'] + context['completed']
            self.emit('STEP_COMPLETED')
            context['completed'] += 1
            self.index = context['start'] + context['completed']
            self.emit('STEP_STARTED', context['steps'][context['completed']].get('title'))

    def _route_robot_xy(self):
        try:
            transform = self.tf_buffer.lookup_transform('map', 'base_link', rclpy.time.Time())
            return transform.transform.translation.x, transform.transform.translation.y
        except Exception as exc:
            raise RuntimeError('Chưa có vị trí robot trên map để bắt đầu tuyến.') from exc

    def _route_robot_pose(self):
        x, y = self._route_robot_xy()
        q = self.tf_buffer.lookup_transform('map', 'base_link', rclpy.time.Time()).transform.rotation
        return x, y, math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z))

    def request_sonar(self):
        self.sonar_keepalive_pub.publish(Empty())

    def _send_route_window(self, start, end, deadline):
        context = self.route_context
        goal = NavigateThroughPoses.Goal()
        goal.behavior_tree = str(Path(__file__).resolve().parent / 'nav2' / 'physical_route.xml')
        for target in context['targets'][start:end]:
            pose = PoseStamped()
            pose.header.frame_id = 'map'
            pose.header.stamp = self.get_clock().now().to_msg()
            pose.pose.position.x = float(target['target_x'])
            pose.pose.position.y = float(target['target_y'])
            yaw = float(target.get('target_yaw', 0))
            pose.pose.orientation.z, pose.pose.orientation.w = math.sin(yaw / 2), math.cos(yaw / 2)
            goal.poses.append(pose)
        self.route_sequence += 1
        sequence = self.route_sequence
        context.update(sequence=sequence, window_start=start, window_end=end, extension=None)
        previous = self.goal
        self.goal_future = self.route_client.send_goal_async(
            goal, feedback_callback=lambda msg: self._on_route_feedback(msg, sequence))
        replacement = self.future_result(self.goal_future, deadline)
        if not replacement.accepted:
            raise RuntimeError('Nav2 từ chối tuyến.')
        self.goal = replacement
        if previous is not None:
            self.finished_goal_ids.add(bytes(previous.goal_id.uuid))
        return self.goal.get_result_async()

    def follow_route(self, steps):
        """Drive a FOLLOW_ROUTE stretch. GuestHoldMixin.run_route resumes it with the steps
        not yet passed, so both modes report progress through _advance_route_progress."""
        if ROUTE_MODE == 'planner':
            if self.plan.get("standby_version"):
                raise RuntimeError("Route standby requires drawn mode")
            return self._follow_route_planner(steps)
        return self._follow_drawn_route(steps)

    def _request_route_relocalization(self):
        """Brake first. Require an acknowledgement so the old pose cannot resume a route."""
        self.stop_pub.publish(Empty())
        self.check_control()
        if self._is_relocalizing():
            self._raise_localization_hold('Xe lệch khỏi tuyến đã vẽ.')
        if not self.localization.get('auto_relocalize') or self.reason():
            raise RuntimeError('Xe lệch khỏi tuyến. Kiểm tra định vị và cảm biến trước khi chạy tiếp.')
        self.relocalize_pub.publish(String(data=json.dumps({
            'trigger': 'route_deviation', 'map': self.plan['map_id'], 'allow_motion': False,
        })))
        if self._is_relocalizing(settle_sec=3.0):
            self._raise_localization_hold('Xe lệch khỏi tuyến đã vẽ.')
        raise RuntimeError('Xe đã dừng do lệch tuyến. Chưa nhận được xác nhận tự định vị.')

    def _approach_route_entry(self, target, route_deadline):
        entry = (target['target_x'], target['target_y'])
        entry_deadline = min(route_deadline, time.monotonic() + target.get('timeout_sec', 120))
        limit = ROUTE_ENTRY_TOLERANCE_M + 0.05
        self.emit('ROUTE_APPROACH', 'Nav2 đang đưa xe trở lại đoạn tuyến đang đi.'
                  if getattr(self, 'route_rejoining', False) else 'Nav2 đang đưa xe tới điểm đầu của tuyến.')
        for attempt in range(2):
            remaining = entry_deadline - time.monotonic()
            if remaining <= 0:
                raise RuntimeError('Hết thời gian xác nhận vị trí tại điểm đầu tuyến.')
            if attempt and (reason := self.reason()):
                raise RuntimeError(f'Chưa xác nhận được định vị ở đầu tuyến. {reason}')
            try:
                self.move({**target, 'timeout_sec': remaining})
            except (RuntimeError, TimeoutError) as exc:
                raise RuntimeError(f'Xe chưa tới được điểm đầu tuyến. {exc}') from exc

            settle_until = min(entry_deadline, time.monotonic() + ROUTE_ENTRY_SETTLE_SECONDS)
            # The final Nav2 result and the map-frame pose arrive on different ROS topics.
            while True:
                reason = self.reason()
                if reason is None:
                    try:
                        distance = math.dist(self._route_robot_xy(), entry)
                    except RuntimeError as exc:
                        reason = str(exc)
                    else:
                        if distance <= limit:
                            return
                if time.monotonic() >= settle_until:
                    break
                self.spin_checked()
            if reason:
                raise RuntimeError(f'Chưa xác nhận được định vị ở đầu tuyến. {reason}')
            if attempt == 0:
                self.emit('ROUTE_APPROACH', f'Xe còn cách điểm đầu {distance * 100:.0f} cm. Nav2 thử vào tuyến thêm một lần.')

        raise RuntimeError(f'Xe còn cách điểm đầu tuyến {distance * 100:.0f} cm sau hai lần tiếp cận (giới hạn {limit * 100:.0f} cm).')

    def _follow_drawn_route(self, steps):
        """Track the admin-drawn polyline with the controller only (no global planner).

        An obstacle holds the robot until the line ahead clears. Only time spent
        attempting to drive counts against the route deadline.
        """
        if self.active_goals:
            raise RuntimeError('Nav2 đang có goal khác; không ghi đè nhiệm vụ đang chạy.')
        self._wait_action_server(self.follow_client, '/follow_path')
        if self.costmap is None or time.monotonic() - self.costmap_at > 3:
            raise RuntimeError('Chưa có costmap Nav2 mới.')
        targets = route_pose_targets(steps)
        # These points were valid when the run began; one that is covered now has an obstacle
        # on it, so wait for it there instead of failing the run.
        started = self.route_resuming or self.round > 0
        for target in targets:
            if not started and not goal_cell_allowed(self.costmap, target['target_x'], target['target_y']):
                raise RuntimeError('Điểm tuyến ngoài map, chưa biết hoặc nằm trong vật cản/vùng cấm.')
        context = dict(start=self.index, steps=steps, targets=targets, completed=0)
        self.route_context = context
        deadline = time.monotonic() + sum(target.get('timeout_sec', 120) for target in targets)
        self.route_mirror = None
        try:
            if self.plan.get("standby_version"):
                from workflow_route_mirror import RouteMirror
                self.route_mirror = RouteMirror()
                self.route_mirror.begin(self, targets)
                self.emit("PI_STANDBY", mission_id=self.route_mirror.mid, count=len(targets))
            self.route_tracking_started = False
            first = targets[0]
            rejoining = getattr(self, 'route_rejoining', False)
            if rejoining:
                # targets are copies. Preserve the saved route and the step/event indices.
                first['target_x'], first['target_y'] = route_rejoin_xy(targets, self._route_robot_xy())
            entry = (first['target_x'], first['target_y'])
            if (rejoining or not self.route_resuming) and math.dist(self._route_robot_xy(), entry) > ROUTE_ENTRY_TOLERANCE_M:
                deadline += self._wait_point_free(first)
                self._approach_route_entry(first, deadline)
            # A closed lap can finish just short of the first marker. Don't insert
            # a tiny reverse segment that creates an extra turnaround goal.
            lead_in = self._route_robot_xy() if self.route_resuming and not rejoining else None
            if lead_in is not None and math.dist(lead_in, entry) <= ROUTE_ENTRY_TOLERANCE_M:
                lead_in = None
            samples = densify(targets, start=lead_in)
            lengths = arc_lengths(samples)
            turns = iter(turnaround_indices(samples))
            turn = next(turns, None)
            self.route_tracking_started = samples[0][3] >= 0
            self.emit('ROUTE_TRACKING', 'Xe bắt đầu bám tuyến đã vẽ.')
            progress, aborts, abort_progress = 0, 0, -1
            blocked_at_distance = None
            self._clear_blocked()
            while True:
                # A controller path must end at the turn before it can include the return leg.
                leg_samples = samples if turn is None else samples[:turn + 1]
                leg_lengths = lengths if turn is None else lengths[:turn + 1]
                window_start = max(0, min(progress, len(leg_samples) - 2))
                robot = self._route_robot_xy()
                window_end = tracking_window_end(leg_samples, leg_lengths, window_start, robot)
                if window_end <= window_start:
                    raise RuntimeError('Các nhánh của đường vẽ quá sát nhau để phân biệt chặng. Giãn tuyến rồi chạy lại.')
                future = self._send_follow_path(samples[window_start:window_end], deadline)
                off_route_since = None
                waiting_for_pose = False
                while True:
                    if not future.done() or waiting_for_pose:
                        waiting_for_pose = bool(self.spin_checked())
                    if time.monotonic() >= deadline:
                        raise TimeoutError('Quá thời gian chờ hoàn thành tuyến.')
                    if waiting_for_pose:
                        # The readiness grace period can include a transient TF
                        # jump. Don't advance steps or preempt with a new path.
                        off_route_since = None
                        if future.done() and future.result().status == GoalStatus.STATUS_CANCELED:
                            break
                        continue
                    robot = self._route_robot_xy()
                    # Check near confirmed progress, even when the controller
                    # has a long path. A distant part must not mask a pose jump.
                    progress = advance(samples, robot, progress, lookahead=min(6, window_end - 1 - progress))
                    if self.route_mirror:
                        reached = samples[progress][3]
                        self.route_mirror.index = (reached if not future.done() and reached < len(targets)-1
                                                   and math.dist(robot, samples[progress][:2]) <= .2 else -1)
                    if not future.done() and math.dist(robot, samples[progress][:2]) > 0.5:
                        now = time.monotonic()
                        if off_route_since is None:
                            off_route_since = now
                        elif now - off_route_since >= 1.5:
                            self._request_route_relocalization()
                    else:
                        off_route_since = None
                    if blocked_at_distance is not None and lengths[progress] - blocked_at_distance >= ROUTE_RESUMED_DISTANCE_M:
                        blocked_at_distance = None
                        self.route_collision_waiting = False
                        self._clear_blocked()
                    if samples[progress][3] >= 0 and progress != turn:
                        self.route_tracking_started = True
                        self._advance_route_progress(samples[progress][3])
                    if future.done():
                        break
                    if (window_end < len(leg_samples) and progress > window_start
                            and lengths[window_end - 1] - lengths[progress] <= WINDOW_HANDOFF_M):
                        extension_end = tracking_window_end(leg_samples, leg_lengths, progress, robot)
                        if extension_end > window_end:
                            future = self._send_follow_path(samples[progress:extension_end], deadline)
                            window_start, window_end = progress, extension_end
                if self.route_mirror:
                    self.route_mirror.index = -1
                result = future.result()
                if self.goal is not None:
                    self.finished_goal_ids.add(bytes(self.goal.goal_id.uuid))
                self.goal = self.goal_future = None
                self._refresh_active_goals()
                remaining = lengths[window_end - 1] - lengths[progress]
                reaches_turn = turn is not None and window_end == turn + 1
                tolerance = ROUTE_ENTRY_TOLERANCE_M if reaches_turn else 0.30
                if result.status == GoalStatus.STATUS_SUCCEEDED and remaining <= tolerance and reached_end(
                        samples[:window_end], robot, tolerance):
                    if reaches_turn:
                        progress = turn
                        self._advance_route_progress(samples[progress][3])
                        turn = next(turns, None)
                        continue
                    if window_end == len(samples):
                        break
                    if progress > window_start:
                        continue
                payload = getattr(result, 'result', None)
                error_code = getattr(payload, 'error_code', 0)
                if error_code == INVALID_CONTROLLER:
                    if self.follow_controller == STRAIGHT_CONTROLLER and self.straight_controller_enabled:
                        # An already-running Nav2 may still have the previous two-controller config.
                        self.straight_controller_enabled = False
                        self.get_logger().warn('Nav2 chưa nạp FollowDrawnStraight. Tiếp tục bằng FollowDrawnPath.')
                        continue
                    raise RuntimeError(f'Navigation chưa nạp bộ điều khiển {DRAWN_ROUTE_CONTROLLER} '
                                       '(bám đường vẽ). Tắt rồi bật lại Navigation trên web.')
                if result.status == GoalStatus.STATUS_CANCELED:
                    if getattr(self, '_is_relocalizing', None) and self._is_relocalizing(settle_sec=0.25):
                        self._raise_localization_hold(
                            (self.localization or {}).get('reason') or 'Mất định vị khi đang bám tuyến'
                        )
                    # Web E-stop / bridge encoder fault / cancel-all: never drive on by ourselves.
                    raise RuntimeError('Tuyến bị dừng từ bên ngoài (dừng khẩn cấp, lỗi encoder hoặc lệnh dừng).')
                if error_code == NO_VALID_CONTROL:
                    # The local controller can still reject the path when the global
                    # costmap centreline is clear. Retry the same section after clearance.
                    if blocked_at_distance is None:
                        blocked_at_distance = lengths[progress]
                        self.route_collision_waiting = True
                        self.emit('STEP_RETRY', 'Xe dừng vì tuyến bị chắn. Chờ đường thông để đi tiếp.')
                    self._mark_blocked()
                    waited, progress = self._wait_or_detour(leg_samples, leg_lengths, progress, deadline)
                    deadline += waited
                    continue
                if error_code == FAILED_TO_MAKE_PROGRESS and self.health.get('speed_limit_below_motor_floor'):
                    limit = self.health.get('speed_limit_mps')
                    if limit is not None and time.monotonic() - self.health_at <= 3:
                        raise RuntimeError(f'Xe dừng vì motor không giữ được mức {limit:.2f} m/s với độ cong của chặng này.')
                aborts = aborts + 1 if progress == abort_progress else 1
                abort_progress = progress
                # A sonar obstacle, or one not yet driven round, is a reason to wait, not a fault.
                if aborts > MAX_ABORTS_WITHOUT_PROGRESS and self.detour_tried and not self._front_obstacle_blocked():
                    detail = getattr(payload, 'error_msg', '') or f'Nav2 status={result.status}, error_code={error_code}'
                    raise RuntimeError(f'Không đi tiếp được trên đường vẽ sau nhiều lần thử. {detail}')
                if blocked_at_distance is None:
                    blocked_at_distance = lengths[progress]
                    self.emit('STEP_RETRY', 'Xe dừng. Chờ xác nhận đường thông để thử đi tiếp trên tuyến.')
                self.route_collision_waiting = True
                self._mark_blocked()
                waited, progress = self._wait_or_detour(leg_samples, leg_lengths, progress, deadline)
                deadline += waited
            self._advance_route_progress(len(steps) - 1)
        finally:
            if self.route_mirror:
                mirror, self.route_mirror = self.route_mirror, None
                mirror.close()
            self.route_collision_waiting = False
            self.route_context = None

    def _wait_action_server(self, client, name):
        deadline = time.monotonic() + 5.0
        while not client.server_is_ready():
            self.spin_checked()
            if time.monotonic() >= deadline:
                raise RuntimeError(f'Không kết nối được Nav2 {name} sau 5 giây. Kiểm tra Navigation.')

    def _send_follow_path(self, samples, deadline):
        goal = FollowPath.Goal()
        self.follow_controller = (STRAIGHT_CONTROLLER
                                  if self.straight_controller_enabled and straight_span(samples)
                                  else DRAWN_ROUTE_CONTROLLER)
        goal.controller_id = self.follow_controller
        path = RosPath()
        path.header.frame_id = 'map'
        path.header.stamp = self.get_clock().now().to_msg()
        for x, y, yaw, _ in samples:
            pose = PoseStamped()
            pose.header = path.header
            pose.pose.position.x, pose.pose.position.y = float(x), float(y)
            pose.pose.orientation.z, pose.pose.orientation.w = math.sin(yaw / 2), math.cos(yaw / 2)
            path.poses.append(pose)
        goal.path = path
        previous = self.goal
        self.goal_future = self.follow_client.send_goal_async(goal)
        handle = self.future_result(self.goal_future, deadline)
        if not handle.accepted:
            self.goal_future = None
            raise RuntimeError('Nav2 từ chối đường vẽ (controller /follow_path).')
        self.goal = handle
        if previous is not None:
            self.finished_goal_ids.add(bytes(previous.goal_id.uuid))
        return handle.get_result_async()

    def _run_escape_action(self, client, goal):
        if (self.spin_checked(waiting_for_path=True) or self.active_goals or not client.server_is_ready()
                or self.costmap is None or time.monotonic() - self.costmap_at > 3):
            return False, 'Nav2 chưa sẵn sàng thực hiện thao tác.'
        deadline = time.monotonic() + 5
        self.goal_future = client.send_goal_async(goal)
        handle = self.future_result(self.goal_future, deadline)
        if not handle.accepted:
            self.goal_future = None
            return False, 'Nav2 từ chối lệnh.'
        self.goal = handle
        result = self.future_result(handle.get_result_async(), deadline)
        self.finished_goal_ids.add(bytes(handle.goal_id.uuid))
        self.goal = self.goal_future = None
        self._refresh_active_goals()
        if result.status == GoalStatus.STATUS_CANCELED:
            if getattr(self, '_is_relocalizing', None) and self._is_relocalizing(settle_sec=0.25):
                self._raise_localization_hold(
                    (self.localization or {}).get('reason') or 'Mất định vị khi đang thoát kẹt'
                )
            raise RunCancelled('Đã dừng thao tác thoát kẹt.')
        if result.status == GoalStatus.STATUS_SUCCEEDED:
            return True, ''
        payload = getattr(result, 'result', None)
        error_code = getattr(payload, 'error_code', 0)
        if client is self.backup_client and error_code == BackUp.Result.COLLISION_AHEAD:
            return False, 'Nav2 thấy vùng thân xe quét khi lùi chạm vùng bị chặn trên bản đồ vật cản.'
        detail = getattr(payload, 'error_msg', '') or f'Mã lỗi Nav2 {error_code}, trạng thái {result.status}'
        return False, f'Nav2 báo {detail.rstrip(".")}.'

    def _back_up_for_escape(self, distance):
        goal = BackUp.Goal()
        goal.target.x = -distance
        goal.speed = 0.10
        goal.time_allowance.sec = 4
        succeeded, detail = self._run_escape_action(self.backup_client, goal)
        if not succeeded:
            self.emit('STEP_RETRY', f'Chưa lùi được an toàn. {detail} Xe tiếp tục chờ đường thông.')
        return succeeded

    def _spin_for_escape(self, yaw):
        goal = Spin.Goal()
        goal.target_yaw = yaw
        goal.time_allowance.sec = 4
        succeeded, _ = self._run_escape_action(self.spin_client, goal)
        return succeeded

    def _wait_point_free(self, target):
        """Wait while an obstacle stands on the first point of a later round."""
        since = time.monotonic()
        if self.round > 0:
            blocked = False
            while not goal_cell_allowed(self.costmap, target['target_x'], target['target_y']):
                if not blocked:
                    self.emit('STEP_RETRY', 'Điểm đầu tuyến bị chắn. Chờ đường thông để đi tiếp.')
                    blocked = True
                self.spin_checked()
        return time.monotonic() - since

    def _wait_route_front_clear(self, until):
        """Retry forward motion when the front clears; Nav2 still checks the full moving footprint.

        Readiness and cancellation are checked throughout; lost sensors never start a detour.
        """
        since = time.monotonic()
        ready_since = since
        waiting_reason = None
        while True:
            self._keep_sonar_alive()
            reason = self.spin_checked(waiting_for_path=True)
            now = time.monotonic()
            if reason:
                ready_since = None
                if reason in WAITABLE_PATH_HEALTH_REASONS and reason != waiting_reason:
                    self.emit('STEP_RETRY', f'{reason} Xe tiếp tục đứng chờ tín hiệu và đường thông.')
                waiting_reason = reason
                continue
            if ready_since is None:
                ready_since = now
                waiting_reason = None
            fresh = self.costmap is not None and self.costmap_at > ready_since and now - self.costmap_at <= 3
            if not fresh or now - ready_since < 1.0:
                continue
            if now >= until:
                return False
            if not self._front_obstacle_blocked():
                return True

    def _follow_route_planner(self, steps):
        if self.active_goals:
            raise RuntimeError('Nav2 đang có goal khác; không ghi đè nhiệm vụ đang chạy.')
        if not self.route_client.server_is_ready():
            deadline = time.monotonic() + 5.0
            while not self.route_client.server_is_ready():
                self.spin_checked()
                if time.monotonic() >= deadline:
                    raise RuntimeError('Không kết nối được Nav2 /navigate_through_poses sau 5 giây. Kiểm tra Navigation.')
        if self.costmap is None or time.monotonic() - self.costmap_at > 3:
            raise RuntimeError('Chưa có costmap Nav2 mới.')
        targets = route_pose_targets(steps)
        for target in targets:
            if not goal_cell_allowed(self.costmap, target['target_x'], target['target_y']):
                raise RuntimeError('Điểm tuyến ngoài map, chưa biết hoặc nằm trong vật cản/vùng cấm.')
        end = route_window_end(targets, 0, self._route_robot_xy())
        if not end:
            raise RuntimeError('Các điểm tuyến quá gần vị trí hiện tại để phân biệt chặng đi; giãn các điểm trên map.')
        context = dict(start=self.index, steps=steps, targets=targets, completed=0)
        self.route_context = context
        deadline = time.monotonic() + sum(target.get('timeout_sec', 120) for target in targets)
        try:
            future = self._send_route_window(0, end, deadline)
            while True:
                if context['extension']:
                    # Same action server + BT: replace its remaining goals while
                    # FollowPath is still running, without a stop at the window end.
                    start, end = context['extension']
                    future = self._send_route_window(start, end, deadline)
                if future.done():
                    result = future.result()
                    if result.status == getattr(GoalStatus, 'STATUS_CANCELED', 5):
                        if getattr(self, '_is_relocalizing', None) and self._is_relocalizing(settle_sec=0.25):
                            self._raise_localization_hold(
                                (self.localization or {}).get('reason') or 'Mất định vị khi đang đi theo tuyến'
                            )
                    if result.status != GoalStatus.STATUS_SUCCEEDED:
                        detail = getattr(getattr(result, 'result', None), 'error_msg', '')
                        raise RuntimeError(f'Nav2 không hoàn thành tuyến (status={result.status}). {detail}'.strip())
                    if context['window_end'] == len(steps):
                        break
                    # A short window may finish before a feedback update permits
                    # extension. Continue the remaining route, never call it done.
                    start = context['window_end']
                    self._advance_route_progress(start)
                    end = route_window_end(targets, start, self._route_robot_xy())
                    if end == start:
                        raise RuntimeError('Các điểm còn lại quá gần để phân biệt tiến trình của tuyến.')
                    future = self._send_route_window(start, end, deadline)
                self.spin_checked()
                if time.monotonic() >= deadline:
                    raise TimeoutError('Quá thời gian chờ Nav2 hoàn thành tuyến.')
            self._advance_route_progress(len(steps) - 1)
            self.finished_goal_ids.add(bytes(self.goal.goal_id.uuid))
            self._refresh_active_goals()
            self.goal = self.goal_future = None
        finally:
            self.route_context = None

    def stop_owned_goal(self):
        if self.goal is not None or self.goal_future is not None:
            # Brake immediately; do not wait on an unresponsive action server.
            self.stop_pub.publish(Empty())
        # A cancel can arrive while the action server is accepting our goal.
        # Wait briefly for its handle, then cancel that exact goal UUID.
        handles = [self.goal] if self.goal is not None else []
        unknown_goal = False
        if self.goal_future is not None:
            until = time.monotonic() + 3
            while not self.goal_future.done() and time.monotonic() < until:
                rclpy.spin_once(self, timeout_sec=0.1)
            if self.goal_future.done():
                try:
                    accepted = self.goal_future.result()
                except Exception:
                    accepted = None  # still cancel any previously accepted window
                unknown_goal = accepted is None
                if accepted is not None and all(accepted is not handle for handle in handles):
                    handles.append(accepted)
            else:
                unknown_goal = True
        for handle in handles:
            if not handle.accepted:
                continue
            future = handle.cancel_goal_async()
            self.stop_pub.publish(Empty())
            until = time.monotonic() + 3
            while not future.done() and time.monotonic() < until:
                rclpy.spin_once(self, timeout_sec=0.1)
            if self.relocalizing_hold:
                # A cancel acknowledgement is not a terminal action result.
                result = handle.get_result_async()
                while not result.done() and time.monotonic() < until:
                    self.spin_idle()
                    self.check_control()
                if not result.done() or result.result().status not in (4, 5, 6):
                    raise RuntimeError('Nav2 chưa xác nhận đã dừng lệnh cũ. Không thể tiếp tục workflow.')
        if self.relocalizing_hold and unknown_goal:
            raise RuntimeError('Chưa xác nhận được lệnh Nav2 cũ. Không thể tiếp tục workflow.')

    def run_route_laps(self, steps, end):
        """Drive a route stretch once, or again and again until stopped when it is endless."""
        start = self.index
        # A resumed first pass may be a suffix. Later infinite laps must use the full route.
        if steps[end - 1]['params'].get('route_forever'):
            source = steps[start]['params'].get('source_route_step_id')
            while source and start > 0 and (steps[start - 1].get('params') or {}).get('source_route_step_id') == source:
                start -= 1
        self.run_route(steps, end)
        while steps[end - 1]['params'].get('route_forever'):
            self.index = end - 1
            self.emit('STEP_COMPLETED')
            self.index = start
            self.emit('STEP_STARTED', steps[start].get('title'))
            # Go on along the drawn line from where the last lap ended.
            self.run_route(steps, end, continuing=True)

    def run_steps(self, steps, ids, start):
        """Run from steps[start], following each step's link, until the flow ends."""
        self.index = start
        visits = 0
        while self.index < len(steps):
            self.run_guarded(self.spin_checked)
            visits += 1
            if visits > 10000:
                raise RuntimeError('Vượt 10000 lần chuyển bước trong một vòng; kiểm tra nhánh lặp.')
            step = steps[self.index]
            self.emit('STEP_STARTED', step.get('title'))
            if step['type'] == 'MOVE':
                end = route_segment_end(steps, self.index)
                if end > self.index:
                    self.run_route_laps(steps, end)
                    self.index = end - 1
                    step = steps[self.index]
                else:
                    self.run_guarded(lambda: self.move(nearest_charger(step['params'], self._route_robot_xy)))
            elif step['type'] == 'WAIT':
                self.run_guarded(lambda: self.wait(step['params'].get('duration_sec', 5)))
            elif self.in_battery_branch and step['type'] in {'SHOW', 'SPEAK'}:
                self.wait(battery_presentation_duration(step))
            else:
                raise RuntimeError(f"Loại bước chưa được hỗ trợ: {step['type']}")
            self.emit('STEP_COMPLETED')
            next_id = step.get('params', {}).get('next_step_id')
            self.index = len(steps) if next_id == 'END' else ids[next_id] if next_id else self.index + 1

    def execute(self):
        try:
            self._execute_rounds()
        except LowBattery as low:
            self.run_battery_branch(low)

    def _execute_rounds(self):
        # Collect real readiness data before sending any action.
        self._wait_navigation_ready()
        config, steps = self.plan['config'], self.plan['steps']
        ids = {step['step_id']: i for i, step in enumerate(steps)}
        cursor = self.plan.get('resume') or {}
        start = cursor.get('index', 0)
        self.round = cursor.get('round', 0)
        if (type(start) is not int or not 0 <= start < len(steps) or type(self.round) is not int
                or self.round < 0 or (config['repeat_mode'] != 'CONTINUOUS' and self.round >= config['repeat_count'])):
            raise RuntimeError('Mốc tiếp tục workflow không hợp lệ.')
        self.index = start
        if cursor:
            if cursor.get('tracking') and ROUTE_MODE == 'drawn':
                self.route_rejoining = True
            self.emit('STARTED', resumed_from=cursor.get('run_id'))
        else:
            self.emit('STARTED')
        if cursor.get('interval'):
            self.run_guarded(lambda: self.wait(config['interval_seconds']))
        while config['repeat_mode'] == 'CONTINUOUS' or self.round < config['repeat_count']:
            self.run_steps(steps, ids, start)
            start = 0
            self.round += 1
            self.emit('ROUND_COMPLETED')
            if config['repeat_mode'] == 'CONTINUOUS' or self.round < config['repeat_count']:
                self.run_guarded(lambda: self.wait(config['interval_seconds']))
        self.emit('COMPLETED')


def main():
    resuming = sys.argv[1:2] == ['--resume']
    request, control, events = map(Path, sys.argv[2:5] if resuming else sys.argv[1:4])
    plan = json.loads(request.read_text(encoding='utf-8'))
    if resuming != bool(plan.get('resume')):
        raise ValueError('Yêu cầu khôi phục không khớp với kế hoạch chạy.')
    rclpy.init()
    node = Executor(plan, control, events)
    try:
        node.execute()
    except RunCancelled as exc:
        node.stop_owned_goal()
        node.emit('CANCELLED', str(exc))
    except Exception as exc:
        node.stop_owned_goal()
        node.emit('FAILED', str(exc))
    finally:
        node.events.close()
        try:
            node.escort_navigation_file.unlink(missing_ok=True)
        except OSError:
            pass
        node.destroy_node()
        rclpy.shutdown()


if __name__ == '__main__':
    main()
