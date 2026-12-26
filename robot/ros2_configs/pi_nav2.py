"""Local Nav2 actions for endpoint and drawn route missions."""
import json
import os
import time
from math import ceil, cos, hypot, sin
from pathlib import Path

from action_msgs.msg import GoalStatus
from geometry_msgs.msg import PoseStamped
from nav2_msgs.action import FollowPath, NavigateToPose
from nav_msgs.msg import OccupancyGrid, Path as RosPath
from rclpy.action import ActionClient
from std_msgs.msg import String

from pi_mission import PiMission, free_cell
from pi_maps import MapCache


class LocalNav2:
    def __init__(self, node, map_id, qos, *, endpoint_only=False):
        self.node = node
        self.map_id = map_id
        self.localized = False
        self.pose = None
        self.loc_at = self.cost_at = 0.0
        self.costmap = self.keepout = None
        self.client = ActionClient(node, NavigateToPose, "/navigate_to_pose")
        self.follow = None if endpoint_only else ActionClient(node, FollowPath, "/follow_path")
        node.create_subscription(String, "/localization/state", self.localization, qos)
        node.create_subscription(OccupancyGrid, "/global_costmap/costmap", self.cost, qos)
        node.create_subscription(OccupancyGrid, "/keepout_filter_mask", self.mask, qos)

    def localization(self, msg):
        data = json.loads(msg.data)
        self.localized = data.get("map") == self.map_id and data.get("state") == "LOCALIZED"
        self.pose = data.get("pose") if self.localized else None
        self.loc_at = time.monotonic()

    def cost(self, msg):
        self.costmap = msg
        self.cost_at = time.monotonic()

    def mask(self, msg):
        self.keepout = msg

    @property
    def session(self):
        return (self.node.pi_status or {}).get("nav_session")

    @property
    def controller(self):
        return (self.node.pi_status or {}).get("controller")

    @property
    def controller_epoch(self):
        return (self.node.pi_status or {}).get("controller_epoch")

    def stationary(self, now):
        motion, at = self.node.pi_motion
        return bool(self.session and motion == "stop" and now - at < 0.6
                    and not self.node.mqtt_cmd.stop_pending and now - self.node.pi_status_time < 1.5)

    def blocked(self, now):
        n = self.node
        age = (n.pi_status or {}).get("sonar_age")
        if not self.session or now - n.pi_status_time > 1.5 or age is None or not 0 <= age <= 0.4:
            return "safety_offline"
        if not n.pi_ws_connected or now - n.last_scan_time > 1 or not n.last_scan_points:
            return "lidar_offline"
        if not n.encoder_guard.valid or not n.has_prev_encoder_ticks or now - n.last_encoder_time > 0.6:
            return "encoder_offline"
        if not self.pose or now - self.loc_at > 2.5:
            return "not_localized"
        if not self.client.server_is_ready():
            return "nav2_offline"
        if self.keepout is None or n.speed_mask is None:
            return "missing_zone_masks"
        if self.costmap is None or now - self.cost_at > 3:
            return "stale_costmap"
        return ""

    def target_blocked(self, target):
        if any(grid.header.frame_id.lstrip("/") != "map" or not free_cell(grid, target["x"], target["y"])
               for grid in (self.costmap, self.keepout)):
            return "unsafe_target"
        return ""

    def follow_ready(self):
        return self.follow is not None and self.follow.server_is_ready()

    def route_blocked(self, points):
        if not self.follow_ready():
            return "follow_path_offline"
        # Validate every vertex before interpolation, including both ends of each leg.
        if any(self.target_blocked(point) for point in points):
            return "unsafe_target"
        grids = (self.costmap, self.keepout)
        spacing = min(grid.info.resolution for grid in grids) / 2
        for a, b in zip(points, points[1:]):
            dx, dy = b["x"] - a["x"], b["y"] - a["y"]
            count = ceil(hypot(dx, dy) / spacing)
            for i in range(1, count):
                x, y = a["x"] + dx * i / count, a["y"] + dy * i / count
                if not all(free_cell(grid, x, y) for grid in grids):
                    return "unsafe_leg"
        return ""

    @staticmethod
    def _pose(x, y, yaw, stamp):
        pose = PoseStamped()
        pose.header.frame_id = "map"
        pose.header.stamp = stamp
        pose.pose.position.x, pose.pose.position.y = float(x), float(y)
        pose.pose.orientation.z, pose.pose.orientation.w = sin(yaw / 2), cos(yaw / 2)
        return pose

    def submit(self, target):
        goal = NavigateToPose.Goal()
        goal.pose = self._pose(target["x"], target["y"], target["yaw"], self.node.get_clock().now().to_msg())
        return self.client.send_goal_async(goal)

    def follow_leg(self, leg, *, final):
        from drawn_route import densify
        # Keep each action on one segment. Sending a complete closed loop can
        # immediately satisfy Nav2's goal checker while still at the start.
        targets = [dict(target_x=p["x"], target_y=p["y"]) for p in leg]
        if final:
            targets[-1]["target_yaw"] = leg[-1]["yaw"]
        stamp = self.node.get_clock().now().to_msg()
        path = RosPath()
        path.header.frame_id, path.header.stamp = "map", stamp
        path.poses = [self._pose(x, y, yaw, stamp) for x, y, yaw, _ in densify(targets)]
        goal = FollowPath.Goal()
        goal.controller_id = "FollowDrawnPath"
        goal.path = path
        return self.follow.send_goal_async(goal)

    @staticmethod
    def outcome(response):
        return {GoalStatus.STATUS_SUCCEEDED: "SUCCEEDED",
                GoalStatus.STATUS_CANCELED: "CANCELED"}.get(response.status, "FAILED")

    def brake(self):
        self.node.last_sent_teleop_pwm = None
        self.node.on_nav_cancel(brake_only=True)

    def stop(self):
        # Force a stop even when the last locally cached command was already zero.
        self.node.last_sent_teleop_pwm = None
        self.node.on_nav_cancel()

    def log_error(self, text):
        self.node.get_logger().error(text)


def attach_missions(node, qos):
    if (node.pi5_ip != "127.0.0.1" or node.mqtt_cmd.broker_host != "127.0.0.1"
            or node.robot_mode != "NAVIGATION" or node.allow_lidar_odom_fallback or node.allow_cmd_vel_odom):
        raise ValueError("Pi Nav2 requires local LiDAR, local MQTT and measured odometry")
    name = os.environ["HCROBOT_MAP_NAME"]
    folder = Path.home() / ".local" / "state" / "hcrobot"
    folder.mkdir(parents=True, exist_ok=True)
    endpoint_only = os.getenv("HCROBOT_PI_NAV_MODE") == "endpoint"
    nav = LocalNav2(node, name, qos, endpoint_only=endpoint_only)
    runner = PiMission(folder / "missions.sqlite3", node.mqtt_cmd, nav, name,
                       os.environ["HCROBOT_MAP_VERSION"], endpoint_only=endpoint_only,
                       maps=MapCache(folder / "maps-v1"))
    node.create_timer(0.05, runner.tick)
    return runner
