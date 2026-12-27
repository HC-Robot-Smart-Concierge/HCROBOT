#!/usr/bin/env python3
"""Localization Manager - cong kiem soat dinh vi va tu dinh vi lai (AMCL + Nav2).

Trang thai phat len /localization/state (std_msgs/String JSON, latched, 5 Hz):
  UNLOCALIZED        vua khoi dong / chua co vi tri / xac minh that bai
  LOCALIZING         dang so LiDAR hoac dang chay tu dinh vi toan ban do
  LOCALIZED          AMCL du chac VA LiDAR khop map lien tuc confirm_sec => duoc tu hanh
  LOCALIZATION_LOST  dang LOCALIZED ma LiDAR het khop map lost_sec => huy goal, dung xe

Luon tu dinh vi khi nhan /localization/relocalize hoac /localization/relocalize_cmd:
  1. SETTLE: dung xe, cho 0.6s lay vong /scan tinh sach nhieu.
  2. GLOBAL_MATCH: quet toan ban do (coarse-to-fine + scan_match) tren worker thread.
     - UNIQUE    -> gui /initialpose + nomotion_update -> khoa LOCALIZED.
     - AMBIGUOUS -> xe that dung yen, cho chon vi tri. Chi mo phong moi cho phep ACTIVE_PROBE.
     - NOT_FOUND -> fallback rai hat AMCL, xe that dung yen.
"""

from concurrent.futures import ThreadPoolExecutor
import json
import math
import os
import sys
import time

import rclpy
from action_msgs.msg import GoalStatus, GoalStatusArray
from action_msgs.srv import CancelGoal
from geometry_msgs.msg import PoseWithCovarianceStamped, Twist
from lifecycle_msgs.msg import State as LifecycleState
from lifecycle_msgs.srv import GetState
from nav_msgs.msg import OccupancyGrid, Odometry
from rclpy.executors import ExternalShutdownException
from rclpy.node import Node
from rclpy.qos import DurabilityPolicy, QoSProfile, ReliabilityPolicy, qos_profile_sensor_data
from rclpy.time import Time
from sensor_msgs.msg import LaserScan
from std_msgs.msg import Empty, String
from std_srvs.srv import Empty as EmptyService
from tf2_ros import Buffer, TransformListener

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from global_localization import (  # noqa: E402
    MATCH_AMBIGUOUS,
    MATCH_NOT_FOUND,
    MATCH_UNIQUE,
    build_likelihood_map,
    compute_odom_delta,
    disambiguate_candidates,
    global_scan_localize,
    normalize_angle,
    pick_safe_move_direction,
)
from localization_logic import (  # noqa: E402
    LOCALIZED,
    LOCALIZING,
    LOST,
    UNLOCALIZED,
    InPlaceTurnMonitor,
    LocalizationStateMachine,
    load_last_pose,
    near_wall_mask,
    save_last_pose,
    scan_match,
)

ACTIVE_GOAL = (GoalStatus.STATUS_ACCEPTED, GoalStatus.STATUS_EXECUTING)
LATCHED = QoSProfile(depth=1, durability=DurabilityPolicy.TRANSIENT_LOCAL,
                     reliability=ReliabilityPolicy.RELIABLE)

SETTLE_SEC = 0.6
PROBE_ADVANCE_M = 0.45
PROBE_LINEAR_MPS = 0.15
PROBE_ANGULAR_RPS = 0.65
PULSE_ON_SEC = 0.30
PULSE_OFF_SEC = 0.55
MAX_SPIN_PULSES = 8
MAX_RELOC_SEC = 26.0
SPIN_CLEARANCE_M = 0.35
ADVANCE_STOP_CLEARANCE_M = 0.35


def _yaw(q):
    return math.atan2(2.0 * (q.w * q.z + q.x * q.y), 1.0 - 2.0 * (q.y * q.y + q.z * q.z))


class LocalizationManager(Node):
    def __init__(self):
        super().__init__("localization_manager")
        self._init_params()
        self._init_state()
        self._init_ros_interfaces()
        self._publish_state()
        self.get_logger().info(
            f"Localization Manager: map '{self.map_name}', khoa tu hanh toi khi LiDAR khop ban do "
            f"(>= {self.sm.good_score:.0%}, huong kem nhi >= {self.sm.min_sector_score:.0%})"
        )

    def _init_params(self):
        p = self.declare_parameter
        self.map_name = str(p("map_name", "").value)
        self.persist_pose = bool(p("persist_pose", True).value)
        default_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "maps", "last_pose"))
        self.pose_path = os.path.join(str(p("pose_dir", default_dir).value), f"{self.map_name or 'map'}.json")
        self.tolerance_m = float(p("match_tolerance_m", 0.15).value)
        default_input_timeout = float(os.getenv("HCROBOT_LOC_INPUT_TIMEOUT_SEC", "3.0"))
        default_lost_sec = float(os.getenv("HCROBOT_LOC_LOST_SEC", "6.0"))
        self.input_timeout = float(p("input_timeout_sec", default_input_timeout).value)
        self.save_period = float(p("save_period_sec", 2.0).value)
        self.auto_relocalize = bool(p("auto_relocalize", True).value)
        self.auto_active_motion = bool(p("auto_active_motion", False).value)
        self.relocalize_cooldown_sec = float(p("relocalize_cooldown_sec", 12.0).value)
        self.relocalize_nomotion_bursts = int(p("relocalize_nomotion_bursts", 8).value)
        self.sm = LocalizationStateMachine(
            good_score=float(p("good_score", 0.55).value),
            lost_score=float(p("lost_score", 0.30).value),
            min_sector_score=float(p("min_sector_score", 0.25).value),
            confirm_sec=float(p("confirm_sec", 2.0).value),
            lost_sec=float(p("lost_sec", default_lost_sec).value),
            localize_timeout_sec=float(p("localize_timeout_sec", 30.0).value),
            max_sigma_xy=float(p("max_sigma_xy", 0.35).value),
            max_sigma_yaw=float(p("max_sigma_yaw", 0.35).value),
        )

    def _init_state(self):
        self.grid = None
        self.mask = None
        self.lmap = None
        self.scan = None
        self.scan_at = None
        self.odom_at = None
        self.odom_pose = None
        self.turn_monitor = InPlaceTurnMonitor()
        self.amcl = None
        self.match = None
        self.matched_scan_stamp_ns = None
        self.match_failure_reason = None
        self.active_goals = 0
        self.active_goals_by_action = {}
        self.pending_source = None
        self.restore_tried = not self.persist_pose
        self.last_cancel = 0.0
        self.last_save = 0.0
        self.last_publish = 0.0
        self.last_relocalize_at = -1e9
        self.relocalize_nomotion_left = 0
        self.relocalize_last_scan_at = 0.0
        self.auto_relocalize_attempted_on_boot = False
        self.amcl_active = False
        self.amcl_state_future = None
        self._executor_pool = ThreadPoolExecutor(max_workers=1)
        self._reset_reloc_pipeline()

    def _reset_reloc_pipeline(self):
        self.reloc_phase = ""
        self.reloc_trigger = ""
        self.reloc_allow_motion = False
        self.reloc_started_at = 0.0
        self.reloc_phase_at = 0.0
        self.reloc_future = None
        self.reloc_global_future = None
        self.reloc_candidates = ()
        self.reloc_probe_origin_odom = None
        self.reloc_advance_start_odom = None
        self.reloc_probe_target_yaw = 0.0
        self.reloc_pulse_count = 0
        self.reloc_moving = False

    def _init_ros_interfaces(self):
        self.create_subscription(OccupancyGrid, "/map", self._on_map, LATCHED)
        self.create_subscription(LaserScan, "/scan", self._on_scan, qos_profile_sensor_data)
        self.create_subscription(Odometry, "/odom", self._on_odom, qos_profile_sensor_data)
        self.create_subscription(PoseWithCovarianceStamped, "/amcl_pose", self._on_amcl, 10)
        self.create_subscription(PoseWithCovarianceStamped, "/initialpose", self._on_initial_pose, 10)
        self.create_subscription(String, "/localization/relocalize_cmd", self._on_relocalize_cmd, 10)
        self.create_subscription(Empty, "/robot/nav_cancel", self._on_external_cancel, 10)
        self.create_subscription(GoalStatusArray, "/navigate_to_pose/_action/status", self._on_goal_status, LATCHED)
        self.create_subscription(GoalStatusArray, "/navigate_through_poses/_action/status",
                                 lambda msg: self._on_goal_status(msg, "route"), LATCHED)
        self.create_subscription(GoalStatusArray, "/backup/_action/status",
                                 lambda msg: self._on_goal_status(msg, "backup"), LATCHED)
        self.create_subscription(GoalStatusArray, "/spin/_action/status",
                                 lambda msg: self._on_goal_status(msg, "spin"), LATCHED)
        self.create_subscription(GoalStatusArray, "/follow_path/_action/status",
                                 lambda msg: self._on_goal_status(msg, "follow"), LATCHED)
        self.state_pub = self.create_publisher(String, "/localization/state", LATCHED)
        self.initial_pub = self.create_publisher(PoseWithCovarianceStamped, "/initialpose", 10)
        self.cmd_vel_pub = self.create_publisher(Twist, "/cmd_vel", 10)
        # Internal braking must never look like an operator cancelling the workflow.
        self.stop_pub = self.create_publisher(Empty, "/robot/nav_pause", 10)
        self.cancel_client = self.create_client(CancelGoal, "/navigate_to_pose/_action/cancel_goal")
        self.route_cancel_client = self.create_client(CancelGoal, "/navigate_through_poses/_action/cancel_goal")
        self.amcl_state_client = self.create_client(GetState, "/amcl/get_state")
        self.global_loc_client = self.create_client(EmptyService, "/reinitialize_global_localization")
        self.nomotion_client = self.create_client(EmptyService, "/request_nomotion_update")
        self.create_service(EmptyService, "/localization/relocalize", self._on_manual_relocalize)
        self.tf_buffer = Buffer()
        self.tf_listener = TransformListener(self.tf_buffer, self)
        self.create_timer(0.2, self._tick)

    # ------------------------------------------------------------------ inputs
    def _on_map(self, msg):
        info = msg.info
        ox, oy = info.origin.position.x, info.origin.position.y
        self.grid = (info.width, info.height, info.resolution, ox, oy)
        self.mask = near_wall_mask(msg.data, info.width, info.height, info.resolution, self.tolerance_m)
        self.lmap = build_likelihood_map(msg.data, info.width, info.height, info.resolution, ox, oy)
        self.get_logger().info(
            f"Nhan ban do {info.width}x{info.height} o ({info.resolution} m/o), "
            f"{len(self.lmap.free_cells)} o trong cho quet toan ban do"
        )

    def _on_scan(self, msg):
        self.scan, self.scan_at = msg, time.monotonic()

    def _on_odom(self, msg):
        self.odom_at = time.monotonic()
        pos = msg.pose.pose.position
        self.odom_pose = (float(pos.x), float(pos.y), _yaw(msg.pose.pose.orientation))
        if not self.active_goals or self.sm.state != LOCALIZED:
            self.turn_monitor.origin = None
        elif self.turn_monitor.exceeded(*self.odom_pose):
            self.turn_monitor.origin = None
            if getattr(self, "auto_relocalize", False) and self._start_relocalize(
                self.odom_at, trigger="auto_relocalize_turn", allow_motion=False, force=True
            ):
                return
            # Fallback when auto-relocalize is disabled/unavailable: latch stop until operator confirms.
            self.restore_tried = True
            self.sm.require_pose_confirmation()
            self._stop_motion()
            self._publish_state()
            self._cancel_goals(self.sm.reason)

    def _on_amcl(self, msg):
        self.amcl = msg

    def _on_external_cancel(self, _msg):
        if self.reloc_phase or self.sm.state == LOST or (
            self.sm.state == LOCALIZING and self.sm.source.startswith(
                ("auto_relocalize", "manual_relocalize", "global_match", "probe_match")
            )
        ):
            self._abort_relocalize("Đã dừng tự định vị theo yêu cầu của người vận hành.")

    def _on_initial_pose(self, msg):
        source = self.pending_source or "web"
        self.pending_source = None
        self.restore_tried = True
        self.amcl = None
        if not source.startswith(("global_match", "probe_match")):
            self._stop_motion()
            self._reset_reloc_pipeline()
        self.relocalize_nomotion_left = max(4, self.relocalize_nomotion_bursts // 2)
        self.relocalize_last_scan_at = 0.0
        self.sm.on_initial_pose(time.monotonic(), source)
        p = msg.pose.pose
        self.get_logger().info(
            f"Vi tri ban dau ({source}): ({p.position.x:.2f}, {p.position.y:.2f}, "
            f"{math.degrees(_yaw(p.orientation)):.0f} deg) - dang xac minh bang LiDAR"
        )
        self._publish_state()

    def _on_manual_relocalize(self, _request, response):
        self._start_relocalize(time.monotonic(), trigger="manual_relocalize", allow_motion=False, force=True)
        return response

    def _on_relocalize_cmd(self, msg):
        try:
            payload = json.loads(msg.data) if msg.data else {}
            if isinstance(payload, dict) and payload.get("trigger") == "route_deviation":
                if self.auto_relocalize and payload.get("map") == self.map_name and self.sm.state == LOCALIZED:
                    self._start_relocalize(time.monotonic(), trigger="auto_relocalize_route",
                                           allow_motion=False, force=True)
                return
            allow_motion = isinstance(payload, dict) and payload.get("allow_motion") is True
        except (ValueError, TypeError):
            allow_motion = False
        self._start_relocalize(time.monotonic(), trigger="manual_relocalize", allow_motion=allow_motion, force=True)

    # ---------------------------------------------------------- relocalization
    def _stop_motion(self):
        self.cmd_vel_pub.publish(Twist())
        self.reloc_moving = False

    def _abort_relocalize(self, reason: str):
        self._stop_motion()
        self._reset_reloc_pipeline()
        self.relocalize_nomotion_left = 0
        self.sm.fail_relocalize(reason)
        self.get_logger().warn(f"Dung tu dinh vi: {reason}")
        self._publish_state()

    def _publish_initial_pose(self, x: float, y: float, yaw: float, source: str,
                              cov_xy: float = 0.20, cov_yaw: float = 0.15):
        msg = PoseWithCovarianceStamped()
        msg.header.frame_id = "map"
        msg.header.stamp = self.get_clock().now().to_msg()
        msg.pose.pose.position.x = float(x)
        msg.pose.pose.position.y = float(y)
        msg.pose.pose.orientation.z = math.sin(yaw / 2.0)
        msg.pose.pose.orientation.w = math.cos(yaw / 2.0)
        msg.pose.covariance[0] = msg.pose.covariance[7] = cov_xy ** 2
        msg.pose.covariance[35] = cov_yaw ** 2
        self.pending_source = source
        self.initial_pub.publish(msg)

    def _start_relocalize(self, now: float, trigger: str, allow_motion: bool, force: bool = False) -> bool:
        if not force and not self.auto_relocalize:
            return False
        if not force and (now - self.last_relocalize_at) < self.relocalize_cooldown_sec:
            return False
        self._stop_motion()
        self.restore_tried = True
        self.last_relocalize_at = now
        self.amcl = None
        self.relocalize_nomotion_left = 0
        self._reset_reloc_pipeline()
        self.reloc_phase = "SETTLE"
        self.reloc_trigger = trigger
        # A stale web client can still send allow_motion=true. Active probing
        # is only available in simulation, including for automatic recovery.
        self.reloc_allow_motion = allow_motion and self.get_parameter("use_sim_time").value
        self.reloc_started_at = now
        self.reloc_phase_at = now
        self.sm.on_global_relocalize(now, source=trigger)
        self.sm.reason = ("Xe xoay quá nhiều tại chỗ. Đang tự định vị lại bằng LiDAR."
                          if trigger == "auto_relocalize_turn" else
                          "Xe đã dừng để lấy dữ liệu LiDAR và tìm lại vị trí.")
        self.get_logger().info(f"Bat dau tu dinh vi ({trigger}, allow_motion={self.reloc_allow_motion})")
        self._publish_state()
        self._cancel_goals("chuan bi tu dinh vi")
        return True

    def _snapshot_scan(self):
        s = self.scan
        if s is None:
            return None
        return (list(s.ranges), float(s.angle_min), float(s.angle_increment),
                max(float(s.range_min), 0.05), float(s.range_max))

    def _start_global_scan_job(self, now: float):
        snap = self._snapshot_scan()
        if snap is None or self.lmap is None or self.mask is None or self.grid is None:
            self._abort_relocalize("Khong co du lieu LiDAR/map de quet.")
            return
        self.reloc_phase = "SCANNING"
        self.reloc_phase_at = now
        self.sm.reason = "Đang so khớp dữ liệu LiDAR với toàn bộ bản đồ."
        self.reloc_future = self._executor_pool.submit(
            global_scan_localize, *snap, self.lmap, self.mask, self.grid,
            self.sm.good_score, self.sm.min_sector_score,
        )
        self._publish_state()

    def _enter_spin_amcl(self, now: float, reason: str):
        self._stop_motion()
        self.reloc_phase = "SPIN_AMCL"
        self.reloc_phase_at = now
        self.reloc_pulse_count = 0
        self.reloc_global_future = None
        if not self.global_loc_client.service_is_ready():
            self._abort_relocalize("AMCL chưa sẵn sàng tìm lại vị trí. Hãy kiểm tra định vị.")
            return
        self.reloc_global_future = self.global_loc_client.call_async(EmptyService.Request())
        self.sm.reason = reason
        self.get_logger().info(f"Chuyen sang SPIN_AMCL: {reason}")
        self._publish_state()

    def _enter_active_probe(self, now: float, candidates):
        self.reloc_candidates = candidates
        snap = self._snapshot_scan()
        if not self.reloc_allow_motion or snap is None or self.odom_pose is None:
            self._finish_ambiguous("Có nhiều vị trí giống nhau. Chọn vị trí và hướng xe trên bản đồ.")
            return
        plan = pick_safe_move_direction(*snap, spin_clearance_m=SPIN_CLEARANCE_M)
        if not plan.can_advance:
            if plan.can_spin:
                self._enter_spin_amcl(now, "Phong doi xung va khong du cho tien, dang xoay tai cho loc hat AMCL...")
            else:
                self._finish_ambiguous(
                    f"Phong doi xung va vat can qua gan ({plan.min_clearance_m:.2f} m), khong the tu nhich."
                )
            return
        self.reloc_probe_origin_odom = self.odom_pose
        self.reloc_advance_start_odom = None
        self.reloc_probe_target_yaw = normalize_angle(self.odom_pose[2] + plan.best_angle_rad)
        self.reloc_pulse_count = 0
        self.reloc_phase = "PROBE_TURN"
        self.reloc_phase_at = now
        self.sm.reason = "Phat hien phong doi xung - dang tu xoay ve huong thoang de pha doi xung..."
        self.get_logger().info(
            f"ACTIVE_PROBE: goc thoang {math.degrees(plan.best_angle_rad):.0f} deg (trong {plan.best_clearance_m:.2f} m)"
        )
        self._publish_state()

    def _finish_ambiguous(self, reason: str):
        self._stop_motion()
        candidates = self.reloc_candidates
        self._reset_reloc_pipeline()
        self.reloc_candidates = candidates
        self.sm.fail_relocalize(reason)
        self.get_logger().warn(reason)
        self._publish_state()

    def _handle_global_result(self, now: float, result):
        self.reloc_candidates = result.candidates
        if result.status == MATCH_UNIQUE and result.candidates:
            top = result.candidates[0]
            source = f"global_match:{self.reloc_trigger}"
            self._reset_reloc_pipeline()
            self.reloc_candidates = (top,)
            self.relocalize_nomotion_left = max(6, self.relocalize_nomotion_bursts)
            self._publish_initial_pose(top.x, top.y, top.yaw, source=source)
            self.sm.reason = f"Đã tìm thấy vị trí khớp {top.score:.0%}. Đang xác minh bằng AMCL."
            self._publish_state()
            return
        if result.status == MATCH_AMBIGUOUS:
            self._enter_active_probe(now, result.candidates)
            return
        if self.reloc_allow_motion:
            self._enter_spin_amcl(now, f"{result.reason} Dang xoay cham tai cho de tim lai...")
        else:
            self._enter_spin_amcl(now, "Chưa tìm được vị trí khớp. Xe đứng yên để AMCL kiểm tra lại toàn bộ bản đồ.")

    def _step_probe_turn(self, now: float):
        snap = self._snapshot_scan()
        if snap is None or self.odom_pose is None:
            self._abort_relocalize("Mat tin hieu scan/odom khi dang xoay pha doi xung.")
            return
        plan = pick_safe_move_direction(*snap, spin_clearance_m=SPIN_CLEARANCE_M)
        if not plan.can_spin:
            self._stop_motion()
            self._finish_ambiguous(f"Dung xoay vi vat can gan ({plan.min_clearance_m:.2f} m).")
            return
        err = normalize_angle(self.reloc_probe_target_yaw - self.odom_pose[2])
        if abs(err) <= math.radians(15.0) or self.reloc_pulse_count >= MAX_SPIN_PULSES:
            self._stop_motion()
            self.reloc_advance_start_odom = self.odom_pose
            self.reloc_phase = "PROBE_ADVANCE"
            self.reloc_phase_at = now
            self.sm.reason = "Dang tu nhich ngan 0.45 m de pha doi xung..."
            self._publish_state()
            return
        elapsed = now - self.reloc_phase_at
        if self.reloc_moving:
            if elapsed >= PULSE_ON_SEC:
                self._stop_motion()
                self.reloc_phase_at = now
        elif elapsed >= PULSE_OFF_SEC:
            cmd = Twist()
            cmd.angular.z = PROBE_ANGULAR_RPS if err > 0 else -PROBE_ANGULAR_RPS
            self.cmd_vel_pub.publish(cmd)
            self.reloc_moving = True
            self.reloc_pulse_count += 1
            self.reloc_phase_at = now

    def _step_probe_advance(self, now: float):
        snap = self._snapshot_scan()
        if snap is None or self.odom_pose is None or self.reloc_advance_start_odom is None:
            self._abort_relocalize("Mat tin hieu scan/odom khi dang nhich pha doi xung.")
            return
        dx, dy, _ = compute_odom_delta(self.reloc_advance_start_odom, self.odom_pose)
        traveled = math.hypot(dx, dy)
        front_plan = pick_safe_move_direction(*snap, spin_clearance_m=0.20, forward_clearance_m=ADVANCE_STOP_CLEARANCE_M)
        front_blocked = self._front_min_range(*snap) < ADVANCE_STOP_CLEARANCE_M
        if traveled >= PROBE_ADVANCE_M or front_blocked or (now - self.reloc_phase_at) >= 4.0 or not front_plan.can_spin:
            self._stop_motion()
            self.reloc_phase = "PROBE_SETTLE"
            self.reloc_phase_at = now
            self.sm.reason = "Da nhich xong, dang doi xe dung han de so khop lai..."
            self._publish_state()
            return
        cmd = Twist()
        cmd.linear.x = PROBE_LINEAR_MPS
        self.cmd_vel_pub.publish(cmd)
        self.reloc_moving = True

    def _front_min_range(self, ranges, angle_min, angle_inc, r_min, r_max) -> float:
        vals = [
            r for k, r in enumerate(ranges)
            if math.isfinite(r) and r_min < r < r_max
            and abs(normalize_angle(angle_min + k * angle_inc)) <= math.radians(30.0)
        ]
        return min(vals) if vals else 0.0

    def _step_probe_disambiguate(self, now: float):
        if self.reloc_future is None:
            if (now - self.reloc_phase_at) < SETTLE_SEC:
                return
            snap = self._snapshot_scan()
            if snap is None or self.odom_pose is None or self.reloc_probe_origin_odom is None:
                self._abort_relocalize("Khong co du lieu scan/odom de phan biet doi xung.")
                return
            delta = compute_odom_delta(self.reloc_probe_origin_odom, self.odom_pose)
            self.reloc_future = self._executor_pool.submit(
                disambiguate_candidates, self.reloc_candidates, delta, *snap,
                self.lmap, self.mask, self.grid, self.sm.good_score, self.sm.min_sector_score,
            )
            return
        if not self.reloc_future.done():
            return
        try:
            result = self.reloc_future.result()
        except Exception as exc:
            self._abort_relocalize(f"Loi phan biet doi xung: {exc}")
            return
        self.reloc_future = None
        if result.status == MATCH_UNIQUE and result.candidates:
            top = result.candidates[0]
            self._reset_reloc_pipeline()
            self.reloc_candidates = (top,)
            self.relocalize_nomotion_left = max(6, self.relocalize_nomotion_bursts)
            self._publish_initial_pose(top.x, top.y, top.yaw, source="probe_match")
            self.sm.reason = f"Da pha doi xung thanh cong ({top.score:.0%}), dang khoa AMCL..."
            self._publish_state()
        else:
            self.reloc_candidates = result.candidates
            self._finish_ambiguous(
                "Phong van doi xung sau khi nhich. Chon 1 vi tri tren Web de xac nhan."
            )

    def _step_spin_amcl(self, now: float):
        if self.reloc_global_future is not None:
            if not self.reloc_global_future.done():
                return
            try:
                self.reloc_global_future.result()
            except Exception as exc:
                self._abort_relocalize(f"AMCL không thể tìm lại vị trí. {exc}")
                return
            self.amcl = None
            self.reloc_global_future = None
            self.relocalize_nomotion_left = max(10, self.relocalize_nomotion_bursts)
            self.reloc_phase_at = now
            return
        if self.sm.state == LOCALIZED:
            self._stop_motion()
            self._reset_reloc_pipeline()
            return
        if not self.reloc_allow_motion:
            return
        snap = self._snapshot_scan()
        if snap is None:
            self._stop_motion()
            return
        plan = pick_safe_move_direction(*snap, spin_clearance_m=SPIN_CLEARANCE_M)
        if not plan.can_spin:
            self._stop_motion()
            return
        if self.reloc_pulse_count >= MAX_SPIN_PULSES:
            self._stop_motion()
            return
        elapsed = now - self.reloc_phase_at
        if self.reloc_moving:
            if elapsed >= PULSE_ON_SEC:
                self._stop_motion()
                self.reloc_phase_at = now
                self.relocalize_nomotion_left = max(self.relocalize_nomotion_left, 3)
        elif elapsed >= PULSE_OFF_SEC:
            cmd = Twist()
            cmd.angular.z = PROBE_ANGULAR_RPS
            self.cmd_vel_pub.publish(cmd)
            self.reloc_moving = True
            self.reloc_pulse_count += 1
            self.reloc_phase_at = now

    def _step_relocalize_pipeline(self, now: float):
        if not self.reloc_phase:
            return
        if self.sm.state == LOCALIZED:
            self._stop_motion()
            self._reset_reloc_pipeline()
            return
        if (now - self.reloc_started_at) >= MAX_RELOC_SEC:
            self._abort_relocalize("Hết thời gian tự định vị. Kiểm tra LiDAR hoặc đặt lại vị trí trên bản đồ.")
            return
        if self.reloc_phase == "SETTLE":
            # AMCL discovery is asynchronous, especially after a manual initial pose.
            # Never search with the moving scan that triggered the stop.
            if (self._amcl_is_active() and self._inputs(now)[0] and self.lmap is not None
                    and self.scan_at >= self.reloc_phase_at + SETTLE_SEC):
                self._start_global_scan_job(now)
        elif self.reloc_phase == "SCANNING":
            if self.reloc_future is not None and self.reloc_future.done():
                try:
                    result = self.reloc_future.result()
                except Exception as exc:
                    self._abort_relocalize(f"Loi quet toan ban do: {exc}")
                    return
                self.reloc_future = None
                self._handle_global_result(now, result)
        elif self.reloc_phase == "PROBE_TURN":
            self._step_probe_turn(now)
        elif self.reloc_phase == "PROBE_ADVANCE":
            self._step_probe_advance(now)
        elif self.reloc_phase == "PROBE_SETTLE":
            self._step_probe_disambiguate(now)
        elif self.reloc_phase == "SPIN_AMCL":
            self._step_spin_amcl(now)

    def _step_relocalize_nomotion(self) -> None:
        if self.relocalize_nomotion_left <= 0:
            return
        if self.sm.state not in (LOST, LOCALIZING):
            self.relocalize_nomotion_left = 0
            return
        if self.scan_at is None or self.scan_at <= self.relocalize_last_scan_at:
            return
        if not self.nomotion_client.service_is_ready():
            return
        self.relocalize_last_scan_at = self.scan_at
        self.relocalize_nomotion_left -= 1
        self.nomotion_client.call_async(EmptyService.Request())

    def _on_goal_status(self, msg, action="pose"):
        self.active_goals_by_action[action] = sum(1 for s in msg.status_list if s.status in ACTIVE_GOAL)
        self.active_goals = sum(self.active_goals_by_action.values())
        self._gate_goals()

    # ---------------------------------------------------------------- main loop
    def _inputs(self, now):
        if self.mask is None:
            return False, "Đang chờ bản đồ từ map_server."
        if self.scan_at is None or now - self.scan_at > self.input_timeout:
            return False, "Chưa nhận LiDAR (/scan): kiểm tra Pi/RPLiDAR và bridge."
        if self.odom_at is None or now - self.odom_at > self.input_timeout:
            return False, "Chưa nhận dữ liệu chuyển động. Kiểm tra encoder và kết nối với robot."
        return True, "Chưa có vị trí. Chọn “Định vị lại” hoặc đặt vị trí trên bản đồ."

    def _lookup(self, child, stamp=None):
        try:
            when = Time.from_msg(stamp) if stamp is not None else Time()
            t = self.tf_buffer.lookup_transform("map", child, when)
        except Exception as exc:
            if stamp is not None:
                self.match_failure_reason = f"Khong co TF tai thoi diem scan: {exc}"
            return None
        tr = t.transform
        return tr.translation.x, tr.translation.y, _yaw(tr.rotation)

    def _compute_match(self):
        self.match_failure_reason = None
        self.matched_scan_stamp_ns = None
        s = self.scan
        if s is None or self.mask is None:
            return None
        if s.header.stamp.sec == 0 and s.header.stamp.nanosec == 0:
            self.match_failure_reason = "Scan thieu timestamp, chua danh gia duoc dinh vi."
            return None
        stamp = Time.from_msg(s.header.stamp)
        scan_age = (self.get_clock().now() - stamp).nanoseconds / 1e9
        if scan_age < -0.1 or scan_age > self.input_timeout:
            self.match_failure_reason = f"Timestamp scan khong hop le hoac du lieu cu ({scan_age:.2f} s)."
            return None
        laser = self._lookup(s.header.frame_id.lstrip("/"), s.header.stamp)
        if laser is None:
            return None
        match = scan_match(list(s.ranges), s.angle_min, s.angle_increment, max(s.range_min, 0.05),
                           s.range_max, laser, self.mask, self.grid)
        if match is None:
            self.match_failure_reason = "Khong du tia LiDAR hop le de kiem tra dinh vi."
        else:
            # Tie the score to this exact sweep, even if a newer scan arrives before publication.
            self.matched_scan_stamp_ns = stamp.nanoseconds
        return match

    def _sigmas(self):
        if self.amcl is None:
            return None, None
        c = self.amcl.pose.covariance
        return math.sqrt(max(c[0], c[7], 0.0)), math.sqrt(max(c[35], 0.0))

    def _try_restore(self) -> bool:
        self.restore_tried = True
        saved = load_last_pose(self.pose_path, self.map_name)
        if saved is None:
            return False
        age_h = (time.time() - saved["saved_at"]) / 3600.0
        self.get_logger().info(
            f"Thu vi tri luu lan truoc ({saved['x']:.2f}, {saved['y']:.2f}), cach day {age_h:.1f} h"
        )
        self._publish_initial_pose(saved["x"], saved["y"], saved["yaw"], source="restore",
                                   cov_xy=0.15, cov_yaw=0.15)
        return True

    def _amcl_is_active(self):
        if self.amcl_active:
            return True
        f = self.amcl_state_future
        if f is not None and f.done():
            self.amcl_state_future = None
            try:
                res = f.result()
            except Exception as exc:
                self.get_logger().warn(f"Chưa đọc được trạng thái AMCL. {exc}", throttle_duration_sec=5.0)
                return False
            self.amcl_active = res is not None and res.current_state.id == LifecycleState.PRIMARY_STATE_ACTIVE
        elif f is None and self.amcl_state_client.service_is_ready():
            self.amcl_state_future = self.amcl_state_client.call_async(GetState.Request())
        return self.amcl_active

    def _tick(self):
        now = time.monotonic()
        inputs_ok, missing = self._inputs(now)
        if self.sm.state == LOST and self.auto_relocalize and inputs_ok:
            # A dropout or the cooldown can prevent the first attempt. Retry on
            # fresh sensor data even if the old map->laser transform is missing.
            self._start_relocalize(now, trigger="auto_relocalize_lost",
                                   allow_motion=self.auto_active_motion)
        if inputs_ok and self.sm.state == UNLOCALIZED and not self.restore_tried and self._amcl_is_active():
            restored = self._try_restore()
            if not restored and self.auto_relocalize and not self.auto_relocalize_attempted_on_boot:
                self.auto_relocalize_attempted_on_boot = True
                self._start_relocalize(now, trigger="auto_relocalize_boot",
                                       allow_motion=self.auto_active_motion)

        self._step_relocalize_pipeline(now)
        self._step_relocalize_nomotion()
        self.match = self._compute_match() if inputs_ok else None
        if inputs_ok and self.match is None and self.match_failure_reason:
            inputs_ok, missing = False, self.match_failure_reason
        sigma_xy, sigma_yaw = self._sigmas()
        before, source = self.sm.state, self.sm.source
        # A still-confident previous AMCL pose must not preempt the global search.
        verifying = (not self.reloc_phase or
                     (self.reloc_phase == "SPIN_AMCL" and self.reloc_global_future is None))
        if (verifying and self.pending_source is None
                and self.sm.update(now, inputs_ok, missing, self.match, sigma_xy, sigma_yaw)):
            self._on_state_transition(now, before, source, inputs_ok)

        self._gate_goals()
        # The physical bridge uses this 5 Hz heartbeat to stop on stale localization.
        self._publish_state()
        if self.sm.state == LOCALIZED and self.persist_pose and now - self.last_save >= self.save_period:
            self._save_pose()
            self.last_save = now

    def _on_state_transition(self, now: float, before: str, source: str, inputs_ok: bool):
        if self.sm.state == UNLOCALIZED and source == "restore":
            if self.auto_relocalize and inputs_ok and not self.auto_relocalize_attempted_on_boot:
                self.auto_relocalize_attempted_on_boot = True
                if self._start_relocalize(now, trigger="auto_relocalize_boot",
                                          allow_motion=self.auto_active_motion):
                    return
            self.sm.reason = ("Vi tri luu lan truoc khong khop LiDAR (xe da bi doi?). "
                              "Bam 'Dinh vi lai' hoac dat vi tri tren Web.")
        elif self.sm.state == UNLOCALIZED and str(source).startswith(("auto_relocalize", "manual_relocalize")):
            self._stop_motion()
            self._reset_reloc_pipeline()
            self.sm.reason = "Chưa xác nhận được vị trí. Chọn vị trí và hướng xe trên bản đồ."
        text = f"{before} -> {self.sm.state}: {self.sm.reason}"
        if self.sm.state in (UNLOCALIZED, LOST):
            self.get_logger().warn(text)
        else:
            self.get_logger().info(text)
        if self.sm.state == LOST:
            self._stop_motion()
            self._publish_state()
            self._cancel_goals("mat dinh vi")
            return
        self._publish_state()

    def _gate_goals(self):
        if self.active_goals and self.sm.should_cancel_goals():
            self._cancel_goals(f"chua dinh vi ({self.sm.state})")

    def _cancel_goals(self, why):
        now = time.monotonic()
        if now - self.last_cancel < 1.0:
            return
        self.last_cancel = now
        self.get_logger().warn(f"Huy goal Nav2 + dung xe: {why}")
        if self.cancel_client.service_is_ready():
            self.cancel_client.call_async(CancelGoal.Request())
        if self.route_cancel_client.service_is_ready():
            self.route_cancel_client.call_async(CancelGoal.Request())
        self.stop_pub.publish(Empty())

    def _save_pose(self):
        pose = self._lookup("base_link")
        if pose is None or not self.map_name:
            return
        try:
            save_last_pose(self.pose_path, self.map_name, *pose)
        except OSError as exc:
            self.get_logger().warn(f"Khong luu duoc vi tri cuoi: {exc}", throttle_duration_sec=30.0)

    def _publish_state(self):
        self.last_publish = time.monotonic()
        sigma_xy, sigma_yaw = self._sigmas()
        m = self.match
        reloc_active = bool(
            self.reloc_phase
            or (self.sm.state == LOCALIZING and str(self.sm.source).startswith(
                ("auto_relocalize", "manual_relocalize", "global_match", "probe_match")
            ))
        )
        state = {
            "state": self.sm.state,
            # Brake during the loss confirmation window, before cancelling the goal.
            # 1.5s covers 1 turn-pulse cycle (1.0s) + weak Wi-Fi jitter without false braking,
            # while still cutting motion before lost_sec if LiDAR/odom actually drops.
            "motion_allowed": bool(
                self.sm.state == LOCALIZED and not reloc_active
                and m and m.score >= self.sm.lost_score
                and self.scan_at is not None and self.last_publish - self.scan_at <= 1.5
                and self.odom_at is not None and self.last_publish - self.odom_at <= 1.5
            ),
            "reason": self.sm.reason,
            "source": self.sm.source,
            "map": self.map_name,
            "pose": self._lookup("base_link") if self.sm.state == LOCALIZED else None,
            "score": round(m.score, 3) if m else None,
            "matched_scan_stamp_ns": self.matched_scan_stamp_ns if m else None,
            "weak_sector": round(m.weak_sector, 3) if m else None,
            "beams": m.beams if m else 0,
            "sigma_xy": round(sigma_xy, 3) if sigma_xy is not None else None,
            "sigma_yaw": round(sigma_yaw, 3) if sigma_yaw is not None else None,
            "good_score": self.sm.good_score,
            "match_failure_reason": self.match_failure_reason,
            "auto_relocalize": self.auto_relocalize,
            "relocalizing": reloc_active,
            "relocalize_phase": self.reloc_phase,
            "candidates": [c.to_dict() for c in self.reloc_candidates],
        }
        self.state_pub.publish(String(data=json.dumps(state, ensure_ascii=False)))

    def destroy_node(self):
        self._stop_motion()
        self._executor_pool.shutdown(wait=False)
        super().destroy_node()


def main():
    rclpy.init()
    node = LocalizationManager()
    try:
        rclpy.spin(node)
    except (KeyboardInterrupt, ExternalShutdownException):
        pass
    except Exception:
        if rclpy.ok():
            raise
    finally:
        if node.sm.state == LOCALIZED and node.persist_pose:
            node._save_pose()
        node.destroy_node()
        rclpy.try_shutdown()


if __name__ == "__main__":
    main()
