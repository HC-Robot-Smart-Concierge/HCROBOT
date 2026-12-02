#!/usr/bin/env python3
"""
Autonomous Navigation & Obstacle Avoidance Demo Node for HC-Robot
in the 19.60 m x 12.60 m hotel lobby.
Features:
- Closed-loop PID Waypoint navigation across the lobby
- Real-time 360-degree LiDAR ray obstacle detection & reactive avoidance
- Terminal telemetry with laser ray distances
"""

import sys
import math
import time
import json
import subprocess
import urllib.request
import threading
try:
    from .lobby_navigation import plan_lobby_route
    from .zone_geometry import distance_to_zone, zone_points, effective_speed_limit
except ImportError:
    from lobby_navigation import plan_lobby_route
    from zone_geometry import distance_to_zone, zone_points, effective_speed_limit

import rclpy
from rclpy.node import Node
from std_msgs.msg import String
from geometry_msgs.msg import Twist, Point, PoseStamped, TransformStamped
from nav_msgs.msg import Odometry
from sensor_msgs.msg import LaserScan, JointState
from visualization_msgs.msg import Marker, MarkerArray
from tf2_ros import TransformBroadcaster

DEFAULT_HOTEL_ZONES = [
    {
        "id": "lobby-v2-keepout-desk",
        "name": "Khu vực bên trong quầy lễ tân",
        "type": "KEEP_OUT",
        "speed_limit": 0,
        "x": 10.735,
        "y": 6.315,
        "width": 1.33,
        "height": 4.17
    },
    {
        "id": "lobby-v2-speed-reception",
        "name": "Lối tiếp khách trước quầy lễ tân",
        "type": "SPEED_ZONE",
        "speed_limit": 0.2,
        "x": 8.75,
        "y": 6.75,
        "width": 2.2,
        "height": 2.6
    },
    {
        "id": "lobby-v2-nostop-east-exit",
        "name": "Khoảng trống trước cửa thoát hiểm",
        "type": "NO_STOP",
        "speed_limit": 0.3,
        "x": 19,
        "y": 3.5,
        "width": 1.2,
        "height": 1.48
    }
]

WAYPOINTS = [
    (7.2, 9.6, "Vị trí chờ robot", "PARK", "lobby-v2-ROBOT_STANDBY"),
    (7.2, 11.25, "Trạm sạc robot", "CHARGER", "lobby-v2-CHARGER_STATION"),
    (0.9, 6.25, "Cửa chính sảnh (Main Entrance)", "WAYPOINT", "lobby-v2-MAIN_ENTRANCE"),
    (8.95, 6.78, "Trước quầy lễ tân (Front Desk)", "WAYPOINT", "lobby-v2-FRONT_DESK"),
    (12.07, 6.25, "Lối nhân viên sau quầy lễ tân", "WAYPOINT", "lobby-v2-STAFF_ONLY"),
    (17.35, 6.96, "Cụm thang máy tầng trệt", "WAYPOINT", "lobby-v2-ELEVATOR"),
    (16.9, 2.15, "Lối vào nhà vệ sinh sảnh", "WAYPOINT", "lobby-v2-RESTROOMS"),
    (17.65, 3.5, "Lối thoát hiểm", "WAYPOINT", "lobby-v2-STAIRS"),
    (3.25, 10.4, "Khu ghế chờ sảnh", "WAYPOINT", "lobby-v2-LOBBY_LOUNGE"),
    (8.1, 6.25, "Khu vực trung tâm sảnh", "WAYPOINT", "lobby-v2-CENTRAL_LOBBY"),
]

SPAWN_X = 7.2
SPAWN_Y = 9.6
SPAWN_YAW = -math.pi / 2

GAZEBO_WAYPOINT_MODELS = {
    'ROBOT_STANDBY': 'wp_marker_standby',
    'CHARGER_STATION': 'wp_marker_charger',
    'FRONT_DESK': 'wp_marker_frontdesk',
    'MAIN_ENTRANCE': 'wp_marker_entrance',
    'ELEVATOR': 'wp_marker_elevator',
    'RESTROOMS': 'wp_marker_restrooms',
    'STAIRS': 'wp_marker_emergency',
    'LOBBY_LOUNGE': 'wp_marker_lounge',
    'STAFF_ONLY': 'wp_marker_staff',
    'CENTRAL_LOBBY': 'wp_marker_central',
}
SIMULATOR_MAP_ID = 'simulator-lobby-v2'
SIMULATOR_MAP_QUERY = f'?map_id={SIMULATOR_MAP_ID}'


class AutonomousNavigator(Node):
    def __init__(self):
        super().__init__('autonomous_navigator')
        
        self.cmd_pub = self.create_publisher(Twist, '/cmd_vel', 10)
        self.joint_pub = self.create_publisher(JointState, '/joint_states', 10)
        self.status_pub = self.create_publisher(String, '/goal_reached', 10)
        self.pose_pub = self.create_publisher(PoseStamped, '/robot_pose', 10)
        self.tf_broadcaster = TransformBroadcaster(self)

        self.odom_sub = self.create_subscription(Odometry, '/odom', self.odom_callback, 10)
        self.scan_sub = self.create_subscription(LaserScan, '/scan', self.scan_callback, 10)
        # Điểm đến A -> B động từ RViz2 '2D Goal Pose' hoặc CLI / Web:
        self.goal_sub = self.create_subscription(PoseStamped, '/goal_pose', self.goal_callback, 10)
        # Lenh chuyen mode: "PATROL", "STANDBY", "STOP"
        self.mode_sub = self.create_subscription(String, '/nav_mode', self.nav_mode_callback, 10)

        # Quản lý Vùng Chức Năng (Keep-out, Speed Limit, No-Stop)
        self.zones = [dict(z) for z in DEFAULT_HOTEL_ZONES]
        self.zone_sub = self.create_subscription(String, '/simulator/hotel_zones', self.zones_callback, 10)
        self.zone_telemetry_pub = self.create_publisher(String, '/zone_telemetry', 10)
        self.zone_marker_pub = self.create_publisher(MarkerArray, '/zone_markers', 10)
        self.waypoint_marker_pub = self.create_publisher(MarkerArray, '/waypoint_markers', 10)
        self.waypoint_sub = self.create_subscription(String, '/simulator/hotel_waypoints', self.waypoints_callback, 10)
        self.last_zone_telemetry_time = 0.0
        self.last_speed_zone_log_id = None
        self.no_stop_stop_detected = 0.0
        self.zone_violation_msg = None
        self.clearing_no_stop = False
        self.layout_pub = self.create_publisher(String, '/simulator/lobby_layout', 10)
        self.marker_timer = self.create_timer(1.0, self.publish_all_markers)
        self.received_live_zones = False
        self.received_live_waypoints = False
        self.waypoint_sync_lock = threading.Lock()
        self.fetch_backend_zones_async()
        self.fetch_backend_waypoints_async()
        
        # Initial pose matches the robot include in hotel_room.world.
        self.current_x = SPAWN_X
        self.current_y = SPAWN_Y
        self.current_yaw = SPAWN_YAW
        self.odom_received = False
        
        # Wheel rotation states for RViz2 RobotModel
        self.wheel_l_pos = 0.0
        self.wheel_r_pos = 0.0
        self.wheel_radius = 0.033
        
        # 360 LiDAR Sectors
        self.min_front_dist = 10.0
        self.min_left_dist = 10.0
        self.min_right_dist = 10.0
        self.lidar_ray_count = 0
        
        # Navigation state: "STANDBY" (túc trực chờ lệnh từ Web/Kiosk) hoặc "POINT_TO_POINT" hoặc "PATROL"
        self.mode = "STANDBY"
        self.standby_stopped = False
        self.custom_goal = None  # (x, y, name)
        self.sub_waypoints = []  # Danh sach diem trung gian ne tuong
        self.target_idx = 0
        self.pause_until = 0.0
        self.avoidance_dir = 0.0          # 1.0 (Trái) hoặc -1.0 (Phải)
        self.avoidance_locked_until = 0.0 # Khóa hướng né để chống đảo chiều giật lắc
        self.cmd_linear_x = 0.0           # Filtered smooth linear velocity
        self.cmd_angular_z = 0.0          # Filtered smooth angular velocity
        self.last_log_time = 0.0
        
        # Control Loop 20Hz (50ms)
        self.timer = self.create_timer(0.05, self.control_loop)
        
        self.get_logger().info("==========================================================")
        self.get_logger().info(" HC-ROBOT AUTONOMOUS LIDAR NAVIGATION (19.60m x 12.60m LOBBY)")
        self.get_logger().info(f" Standby (X={SPAWN_X:.2f}, Y={SPAWN_Y:.2f})")
        self.get_logger().info(" Tích hợp Zone: Keep-out, Speed Limit, No-Stop trực tiếp ")
        self.get_logger().info("==========================================================")

    def is_inside_zone(self, x, y, zone):
        return self.get_zone_proximity(x, y, zone) <= 1e-9

    def get_zone_proximity(self, x, y, zone):
        return distance_to_zone(x, y, zone)

    def get_active_zone(self, x, y):
        priority = {'KEEP_OUT': 3, 'NO_STOP': 2, 'SPEED_ZONE': 1, 'SLOW_SPEED': 1}
        matching = []
        for z in self.zones:
            if self.is_inside_zone(x, y, z):
                matching.append(z)
        if not matching:
            return None
        matching.sort(key=lambda z: priority.get(z.get('type', ''), 0), reverse=True)
        return matching[0]

    def zones_callback(self, msg: String):
        try:
            data = json.loads(msg.data)
            if isinstance(data, list):
                self.received_live_zones = True
                self.zones = data
                self.get_logger().info(f"[ĐỒNG BỘ ZONES] Nhận {len(self.zones)} vùng chức năng từ Web!")
                self.publish_zone_markers()
        except Exception as e:
            self.get_logger().error(f"Lỗi khi giải mã /hotel_zones: {e}")

    def fetch_backend_waypoints_async(self):
        def _fetch():
            try:
                req = urllib.request.Request("http://127.0.0.1:8000/api/v1/map/waypoints" + SIMULATOR_MAP_QUERY, headers={'User-Agent': 'HC-Robot-Nav'})
                with urllib.request.urlopen(req, timeout=2.0) as resp:
                    if resp.status == 200:
                        data = json.loads(resp.read().decode('utf-8'))
                        if isinstance(data, list):
                            with self.waypoint_sync_lock:
                                if not self.received_live_waypoints:
                                    self.apply_waypoints(data)
            except Exception:
                pass
        t = threading.Thread(target=_fetch, daemon=True)
        t.start()

    def fetch_backend_zones_async(self):
        def _fetch():
            try:
                req = urllib.request.Request("http://127.0.0.1:8000/api/v1/map/zones" + SIMULATOR_MAP_QUERY, headers={'User-Agent': 'HC-Robot-Nav'})
                with urllib.request.urlopen(req, timeout=2.0) as resp:
                    if resp.status == 200:
                        data = json.loads(resp.read().decode('utf-8'))
                        if isinstance(data, list) and not self.received_live_zones:
                            self.zones = data
                            self.get_logger().info(f"[ZONES CSDL] Đã tải thành công {len(self.zones)} vùng từ Backend!")
                            self.publish_zone_markers()
            except Exception:
                pass
        t = threading.Thread(target=_fetch, daemon=True)
        t.start()

    def publish_zone_markers(self):
        if not self.zones:
            return
        now_msg = self.get_clock().now().to_msg()
        ma = MarkerArray()

        for idx, z in enumerate(self.zones):
            z_type = z.get('type', 'KEEP_OUT')
            zx = float(z.get('x', 0.0) or 0.0)
            zy = float(z.get('y', 0.0) or 0.0)
            zw = float(z.get('width', 2.0) or 2.0)
            zh = float(z.get('height', 2.0) or 2.0)
            name = z.get('name', f"Zone-{idx}")

            box = Marker()
            box.header.stamp = now_msg
            box.header.frame_id = 'map'
            box.ns = 'hotel_zones_box'
            box.id = idx * 2
            box.type = Marker.CUBE
            box.action = Marker.ADD
            box.pose.position.x = zx
            box.pose.position.y = zy
            box.pose.position.z = 0.5
            yaw = math.radians(float(z.get('yaw') or 0.0))
            box.pose.orientation.z = math.sin(yaw / 2)
            box.pose.orientation.w = math.cos(yaw / 2)
            box.scale.x = zw
            box.scale.y = zh
            box.scale.z = 1.0

            if z_type == 'KEEP_OUT':
                box.color.r, box.color.g, box.color.b, box.color.a = 0.90, 0.15, 0.15, 0.35
            elif z_type in ('SPEED_ZONE', 'SLOW_SPEED'):
                box.color.r, box.color.g, box.color.b, box.color.a = 0.95, 0.65, 0.05, 0.30
            elif z_type == 'NO_STOP':
                box.color.r, box.color.g, box.color.b, box.color.a = 0.88, 0.12, 0.45, 0.35
            else:
                box.color.r, box.color.g, box.color.b, box.color.a = 0.30, 0.45, 0.90, 0.25
            if z.get('vertices') is not None:
                box.type = Marker.LINE_STRIP
                box.pose.position.x = box.pose.position.y = 0.0
                box.pose.position.z = 0.04
                box.pose.orientation.z, box.pose.orientation.w = 0.0, 1.0
                box.scale.x = 0.04
                box.color.a = 0.9
                points = zone_points(z)
                box.points = [Point(x=x, y=y, z=0.0) for x, y in points + points[:1]]
            ma.markers.append(box)

            txt = Marker()
            txt.header.stamp = now_msg
            txt.header.frame_id = 'map'
            txt.ns = 'hotel_zones_text'
            txt.id = idx * 2 + 1
            txt.type = Marker.TEXT_VIEW_FACING
            txt.action = Marker.ADD
            txt.pose.position.x = zx
            txt.pose.position.y = zy
            txt.pose.position.z = 1.15
            txt.pose.orientation.w = 1.0
            txt.scale.z = 0.28
            txt.color.r, txt.color.g, txt.color.b, txt.color.a = 1.0, 1.0, 1.0, 0.95

            if z_type == 'KEEP_OUT':
                txt.text = f"[CẤM VÀO] {name}"
            elif z_type in ('SPEED_ZONE', 'SLOW_SPEED'):
                txt.text = f"[TỐC ĐỘ {z.get('speed_limit', 0.2)}m/s] {name}"
            elif z_type == 'NO_STOP':
                txt.text = f"[CẤM DỪNG] {name}"
            else:
                txt.text = name
            ma.markers.append(txt)

        self.zone_marker_pub.publish(ma)

    def publish_waypoint_markers(self):
        if not WAYPOINTS:
            return
        now_msg = self.get_clock().now().to_msg()
        ma = MarkerArray()

        for idx, wp in enumerate(WAYPOINTS):
            wx = float(wp[0])
            wy = float(wp[1])
            name = str(wp[2])
            wp_type = (wp[3] if len(wp) > 3 else "WAYPOINT").upper()

            # Cylinder ground beacon
            disk = Marker()
            disk.header.stamp = now_msg
            disk.header.frame_id = 'map'
            disk.ns = 'hotel_waypoint_disk'
            disk.id = idx * 2
            disk.type = Marker.CYLINDER
            disk.action = Marker.ADD
            disk.pose.position.x = wx
            disk.pose.position.y = wy
            disk.pose.position.z = 0.02
            disk.pose.orientation.w = 1.0
            disk.scale.x = 0.50
            disk.scale.y = 0.50
            disk.scale.z = 0.04

            # Cung loai thi cung mau:
            # - CHARGER: Xanh ngoc / La nhat (Mint Green)
            # - PARK: Diem cho sanh -> Xanh duong nhat (Light Blue)
            # - WAYPOINT: End thuong -> Xam nhat (Light Gray)
            if wp_type in ("CHARGER", "DOCKING_TARGET"):
                disk.color.r, disk.color.g, disk.color.b, disk.color.a = 0.20, 0.83, 0.60, 0.85
            elif wp_type in ("PARK", "PARKING_SPOT"):
                disk.color.r, disk.color.g, disk.color.b, disk.color.a = 0.38, 0.65, 0.98, 0.85
            else:
                disk.color.r, disk.color.g, disk.color.b, disk.color.a = 0.58, 0.64, 0.72, 0.85
            ma.markers.append(disk)

            # Floating text
            txt = Marker()
            txt.header.stamp = now_msg
            txt.header.frame_id = 'map'
            txt.ns = 'hotel_waypoint_text'
            txt.id = idx * 2 + 1
            txt.type = Marker.TEXT_VIEW_FACING
            txt.action = Marker.ADD
            txt.pose.position.x = wx
            txt.pose.position.y = wy
            txt.pose.position.z = 0.60
            txt.pose.orientation.w = 1.0
            txt.scale.z = 0.25
            txt.color.r, txt.color.g, txt.color.b, txt.color.a = 1.0, 1.0, 1.0, 0.95
            txt.text = f"[{wp_type}] {name}" if wp_type in ("CHARGER", "PARK") else name
            ma.markers.append(txt)

        self.waypoint_marker_pub.publish(ma)

    def sync_gazebo_marker_pose(self, model_name, x, y, z=0.01):
        """Goi truc tiep dich vu Gazebo set_pose de di chuyen model tren sa ban 3D."""
        if not model_name:
            return
        
        req_str = f'name: "{model_name}", position: {{x: {x:.2f}, y: {y:.2f}, z: {z:.2f}}}'
        bash_cmd = (
            "source /opt/ros/jazzy/setup.bash && "
            "export GZ_CONFIG_PATH=/opt/ros/jazzy/opt/gz_sim_vendor/share/gz:/opt/ros/jazzy/opt/gz_gui_vendor/share/gz:/opt/ros/jazzy/opt/gz_msgs_vendor/share/gz:/opt/ros/jazzy/opt/gz_transport_vendor/share/gz:/opt/ros/jazzy/opt/gz_plugin_vendor/share/gz:/opt/ros/jazzy/opt/sdformat_vendor/share/gz:/opt/ros/jazzy/opt/gz_fuel_tools_vendor/share/gz && "
            f"gz service -s /world/hotel_lobby_world/set_pose --reqtype gz.msgs.Pose --reptype gz.msgs.Boolean --timeout 2000 --req '{req_str}'"
        )
        try:
            res = subprocess.run(["bash", "-c", bash_cmd], capture_output=True, text=True, timeout=3)
            if res.returncode == 0:
                self.get_logger().info(f"[GAZEBO POSE] Da cap nhat '{model_name}' -> ({x:.2f}, {y:.2f}, {z:.2f})")
            else:
                self.get_logger().debug(f"[GAZEBO POSE] set_pose res: {res.stderr.strip() or res.stdout.strip()}")
        except Exception as e:
            self.get_logger().debug(f"[GAZEBO POSE] Exception: {e}")

    def waypoints_callback(self, msg):
        try:
            data = json.loads(msg.data)
            if isinstance(data, list):
                with self.waypoint_sync_lock:
                    self.apply_waypoints(data)
                    self.received_live_waypoints = True
        except Exception as error:
            self.get_logger().error(f"[WAYPOINTS] {error}")

    def apply_waypoints(self, data):
        global WAYPOINTS
        points = [
            (float(item['x']), float(item['y']), item.get('name') or 'Waypoint',
             (item.get('type') or 'WAYPOINT').upper(), str(item['id']))
            for item in data
        ]
        if points == WAYPOINTS:
            return
        WAYPOINTS = points
        standard_models = GAZEBO_WAYPOINT_MODELS
        marker_points = {standard_models[p[4].removeprefix('lobby-v2-')]: p for p in points if p[4].removeprefix('lobby-v2-') in standard_models}
        free_models = [model for model in standard_models.values() if model not in marker_points]
        custom_points = [p for p in points if p[4].removeprefix('lobby-v2-') not in standard_models]
        marker_points.update(zip(free_models, custom_points))

        for model in standard_models.values():
            point = marker_points.get(model)
            if point:
                self.sync_gazebo_marker_pose(model, point[0], point[1])
            else:
                self.sync_gazebo_marker_pose(model, 0.0, 0.0, z=-10.0)
        self.publish_waypoint_markers()

    def publish_all_markers(self):
        self.layout_pub.publish(String(data=SIMULATOR_MAP_ID))
        self.publish_zone_markers()
        self.publish_waypoint_markers()

    def goal_callback(self, msg: PoseStamped):
        """Tiếp nhận điểm đích A -> B từ RViz2 '2D Goal Pose' hoặc Web API."""
        gx = msg.pose.position.x
        gy = msg.pose.position.y

        # Kiểm tra mục tiêu có vi phạm Vùng Chức Năng không:
        for z in self.zones:
            if z.get('type') == 'KEEP_OUT' and self.is_inside_zone(gx, gy, z):
                self.get_logger().error(f"[VÙNG CẤM] Điểm đến ({gx:.2f}, {gy:.2f}) nằm trong Keep-out Zone '{z.get('name')}'! Từ chối mục tiêu.")
                status_msg = String()
                status_msg.data = f"REJECTED:KEEP_OUT:{z.get('name')}"
                self.status_pub.publish(status_msg)
                return
            if z.get('type') == 'NO_STOP' and self.is_inside_zone(gx, gy, z):
                self.get_logger().warn(f"[VÙNG CẤM DỪNG] Điểm đến ({gx:.2f}, {gy:.2f}) nằm trong No-Stop Zone '{z.get('name')}'! Không thể đặt đích dừng tại đây.")
                status_msg = String()
                status_msg.data = f"REJECTED:NO_STOP:{z.get('name')}"
                self.status_pub.publish(status_msg)
                return

        route = plan_lobby_route((self.current_x, self.current_y), (gx, gy), self.zones)
        if not route:
            self.status_pub.publish(String(data='REJECTED:NO_CLEAR_ROUTE'))
            return

        self.sub_waypoints = [(x, y, f"({x:.2f}, {y:.2f})") for x, y in route]
        self.custom_goal = self.sub_waypoints[0]
        self.mode = "POINT_TO_POINT"
        self.standby_stopped = False
        self.pause_until = 0.0
        self.get_logger().info(
            f"[NHẬN LỆNH A -> B] Sinh lộ trình {len(self.sub_waypoints)} điểm né tường tới: X={gx:.2f}, Y={gy:.2f}"
        )
        self.print_next_target()

    def nav_mode_callback(self, msg: String):
        """Tiếp nhận lệnh chuyển đổi chế độ từ Web API: PATROL / STANDBY / STOP."""
        cmd = msg.data.strip().upper()
        if cmd == "PATROL":
            self.mode = "PATROL"
            self.standby_stopped = False
            self.get_logger().info("[MODE] Chuyển sang chế độ TUẦN TRA (PATROL)")
            self.print_next_target()
        elif cmd in ("STANDBY", "STOP"):
            self.mode = "STANDBY"
            self.sub_waypoints = []
            self.custom_goal = None
            self.publish_stop()
            self.standby_stopped = True
            self.get_logger().info("[MODE] Chuyển sang chế độ DỪNG (STANDBY)")

    def print_next_target(self):
        if self.mode == "POINT_TO_POINT" and self.custom_goal:
            tx, ty, name = self.custom_goal
            self.get_logger().info(f">> [ĐÍCH ĐẾN A -> B]: {name}")
        elif self.mode == "PATROL" and (route := WAYPOINTS):
            index = self.target_idx % len(route)
            tx, ty, name = route[index][:3]
            self.get_logger().info(f">> [TUẦN TRA {index + 1}/{len(route)}] Đang hướng tới: {name} (X={tx:.2f}, Y={ty:.2f})")
        else:
            self.get_logger().info(f">> [STANDBY]: Túc trực tại ({self.current_x:.2f}, {self.current_y:.2f})")

    def publish_joint_states(self, linear_vel, angular_vel, dt=0.05):
        wheel_sep = 0.297
        v_l = linear_vel - (angular_vel * wheel_sep / 2.0)
        v_r = linear_vel + (angular_vel * wheel_sep / 2.0)
        
        self.wheel_l_pos += (v_l / self.wheel_radius) * dt
        self.wheel_r_pos += (v_r / self.wheel_radius) * dt
        
        js = JointState()
        js.header.stamp = self.get_clock().now().to_msg()
        js.header.frame_id = 'base_link'
        js.name = ['left_wheel_joint', 'right_wheel_joint']
        js.position = [float(self.wheel_l_pos), float(self.wheel_r_pos)]
        js.velocity = [float(v_l / self.wheel_radius), float(v_r / self.wheel_radius)]
        self.joint_pub.publish(js)

    def odom_callback(self, msg: Odometry):
        local_x = msg.pose.pose.position.x
        local_y = msg.pose.pose.position.y

        cos_yaw0 = math.cos(SPAWN_YAW)
        sin_yaw0 = math.sin(SPAWN_YAW)

        world_dx = local_x * cos_yaw0 - local_y * sin_yaw0
        world_dy = local_x * sin_yaw0 + local_y * cos_yaw0

        self.current_x = SPAWN_X + world_dx
        self.current_y = SPAWN_Y + world_dy

        q = msg.pose.pose.orientation
        siny_cosp = 2.0 * (q.w * q.z + q.x * q.y)
        cosy_cosp = 1.0 - 2.0 * (q.y * q.y + q.z * q.z)
        odom_yaw = math.atan2(siny_cosp, cosy_cosp)
        total_yaw = SPAWN_YAW + odom_yaw
        self.current_yaw = math.atan2(math.sin(total_yaw), math.cos(total_yaw))
        self.odom_received = True

        now_msg = self.get_clock().now().to_msg()

        world_pose = PoseStamped()
        world_pose.header.stamp = now_msg
        world_pose.header.frame_id = 'map'
        world_pose.pose.position.x = float(self.current_x)
        world_pose.pose.position.y = float(self.current_y)
        world_pose.pose.position.z = float(msg.pose.pose.position.z)
        world_pose.pose.orientation.x = 0.0
        world_pose.pose.orientation.y = 0.0
        world_pose.pose.orientation.z = math.sin(self.current_yaw / 2.0)
        world_pose.pose.orientation.w = math.cos(self.current_yaw / 2.0)
        self.pose_pub.publish(world_pose)

        t_map = TransformStamped()
        t_map.header.stamp = now_msg
        t_map.header.frame_id = 'map'
        t_map.child_frame_id = 'odom'
        t_map.transform.translation.x = float(SPAWN_X)
        t_map.transform.translation.y = float(SPAWN_Y)
        t_map.transform.translation.z = 0.0
        t_map.transform.rotation.x = 0.0
        t_map.transform.rotation.y = 0.0
        t_map.transform.rotation.z = math.sin(SPAWN_YAW / 2.0)
        t_map.transform.rotation.w = math.cos(SPAWN_YAW / 2.0)
        self.tf_broadcaster.sendTransform(t_map)

        t = TransformStamped()
        t.header.stamp = now_msg
        t.header.frame_id = 'odom'
        t.child_frame_id = 'base_link'
        t.transform.translation.x = msg.pose.pose.position.x
        t.transform.translation.y = msg.pose.pose.position.y
        t.transform.translation.z = msg.pose.pose.position.z
        t.transform.rotation = msg.pose.pose.orientation
        self.tf_broadcaster.sendTransform(t)

    def scan_callback(self, msg: LaserScan):
        if not msg.ranges:
            return
            
        self.lidar_ray_count = len(msg.ranges)
        front_ranges = []
        left_ranges = []
        right_ranges = []

        for i, r in enumerate(msg.ranges):
            angle = msg.angle_min + i * msg.angle_increment
            norm_ang = math.atan2(math.sin(angle), math.cos(angle))
            deg = math.degrees(norm_ang)

            # Loc bo tia phan xa tu chinh than xe / camera mount cua robot (ban kinh ~0.22m)
            valid = (not math.isnan(r)) and (r > 0.22) and (r <= msg.range_max)
            if valid:
                if -40.0 <= deg <= 40.0:
                    front_ranges.append(r)
                elif 40.0 < deg <= 90.0:
                    left_ranges.append(r)
                elif -90.0 <= deg < -40.0:
                    right_ranges.append(r)

        self.min_front_dist = min(front_ranges) if front_ranges else 10.0
        self.min_left_dist = min(left_ranges) if left_ranges else 10.0
        self.min_right_dist = min(right_ranges) if right_ranges else 10.0

    def control_loop(self):
        if not self.odom_received:
            self.publish_joint_states(0.0, 0.0)
            return

        now = time.time()
        active_zone = self.get_active_zone(self.current_x, self.current_y)
        speed_limit = effective_speed_limit(self.current_x, self.current_y, self.zones)

        # Định kỳ publish telemetry vùng (2Hz)
        if now - self.last_zone_telemetry_time > 0.5:
            self.last_zone_telemetry_time = now
            z_tel = {
                "in_zone": active_zone is not None,
                "zone_id": active_zone.get("id") if active_zone else None,
                "zone_name": active_zone.get("name") if active_zone else None,
                "zone_type": active_zone.get("type") if active_zone else None,
                "speed_limit": speed_limit,
                "violation": self.zone_violation_msg,
            }
            tel_msg = String()
            tel_msg.data = json.dumps(z_tel)
            self.zone_telemetry_pub.publish(tel_msg)

        # STOP/STANDBY always wins over NO_STOP: never move without an active goal.
        if self.mode == "STANDBY":
            self.clearing_no_stop = False
            if active_zone and active_zone.get("type") == "NO_STOP":
                self.zone_violation_msg = f"Stopped in NO_STOP zone '{active_zone.get('name')}'; waiting for a safe goal."
            if not self.standby_stopped:
                self.publish_stop()
                self.standby_stopped = True
            if now - self.last_log_time > 4.0:
                self.last_log_time = now
                self.get_logger().info(f"[STANDBY] Sẵn sàng tại ({self.current_x:.2f}, {self.current_y:.2f})")
            return

        route = WAYPOINTS
        if self.mode == "POINT_TO_POINT" and self.custom_goal:
            tx, ty, name = self.custom_goal
        else:
            if not route:
                self.mode = "STANDBY"
                self.publish_stop()
                self.standby_stopped = True
                return
            self.target_idx %= len(route)
            tx, ty, name = route[self.target_idx][:3]
        
        dx = tx - self.current_x
        dy = ty - self.current_y
        dist_to_target = math.hypot(dx, dy)
        
        if now - self.last_log_time > 1.5:
            self.last_log_time = now
            zone_tag = f" | [Zone: {active_zone['name']}]" if active_zone else ""
            self.get_logger().info(
                f"[{self.mode}] Mũi: {self.min_front_dist:.2f}m | Trái: {self.min_left_dist:.2f}m | Phải: {self.min_right_dist:.2f}m "
                f"-> Tại ({self.current_x:.2f}, {self.current_y:.2f}){zone_tag} -> Cách {name}: {dist_to_target:.2f}m"
            )

        # 2. Xử lý Pause tại Waypoint: Tuyệt đối không dừng nếu đang trong NO_STOP zone
        if self.pause_until > 0.0:
            if active_zone and active_zone.get("type") == "NO_STOP":
                self.get_logger().warn(
                    f"[NO-STOP ZONE] Bỏ qua thời gian tạm dừng vì đang trong '{active_zone.get('name')}', tiếp tục di chuyển!"
                )
                self.pause_until = 0.0
            elif now < self.pause_until:
                self.publish_stop()
                return
            else:
                self.pause_until = 0.0
                if self.mode == "PATROL":
                    self.target_idx = (self.target_idx + 1) % len(route)
                    self.print_next_target()

        # 3. Đã tới đích (< 0.35m)
        in_no_stop = active_zone and active_zone.get("type") == "NO_STOP"
        final_goal = self.mode == "POINT_TO_POINT" and len(self.sub_waypoints) <= 1
        if dist_to_target < 0.35 and not (final_goal and in_no_stop):
            if self.mode == "POINT_TO_POINT":
                if len(self.sub_waypoints) > 1:
                    self.get_logger().info(f"==> Đã qua điểm trung gian: {name}, tiếp tục hành trình...")
                    self.sub_waypoints.pop(0)
                    self.custom_goal = self.sub_waypoints[0]
                    self.print_next_target()
                    return
                else:
                    self.get_logger().info(f"[SUCCESS] ĐÃ ĐẾN NƠI: {name}! Dừng xe an toàn tại điểm B.")
                    self.publish_stop()
                    self.standby_stopped = True
                    status_msg = String()
                    status_msg.data = f"REACHED:{tx:.2f},{ty:.2f}:{name}"
                    self.status_pub.publish(status_msg)
                    self.custom_goal = None
                    self.sub_waypoints = []
                    self.mode = "STANDBY"
                    self.pause_until = 0.0
                    return
            elif in_no_stop:
                self.target_idx = (self.target_idx + 1) % len(route)
                self.pause_until = 0.0
                self.print_next_target()
                return
            else:
                self.get_logger().info(f"==> ĐÃ ĐẾN NƠI: {name}! Tạm dừng 2s tiếp nhận...")
                self.publish_stop()
                self.pause_until = now + 2.0
                return

        # 4. Điều hướng mục tiêu cơ bản
        target_yaw = math.atan2(dy, dx)
        target_heading = math.atan2(math.sin(target_yaw - self.current_yaw), math.cos(target_yaw - self.current_yaw))
        d_safe = 0.65       # Vùng cảnh báo vật cản 65cm
        d_stop = 0.25       # Khoảng cách phanh dừng khẩn cấp 25cm

        # Kiểm tra vật cản phía trước bằng LiDAR (co deadband chong dao huong giat lac)
        avoidance_offset = 0.0
        if self.min_front_dist < d_safe:
            if now > self.avoidance_locked_until:
                # Chi dao huong khi do chenh lech khoang trong trai/phai vuot qua 0.15m
                if abs(self.min_left_dist - self.min_right_dist) > 0.15:
                    self.avoidance_dir = 1.0 if self.min_left_dist > self.min_right_dist else -1.0
                elif self.avoidance_dir == 0.0:
                    self.avoidance_dir = 1.0 if target_heading >= 0 else -1.0
                self.avoidance_locked_until = now + 2.0
            obstacle_urgency = max(0.0, min(1.0, (d_safe - self.min_front_dist) / (d_safe - d_stop)))
            avoidance_offset = self.avoidance_dir * (1.10 * obstacle_urgency)
        else:
            if now > self.avoidance_locked_until:
                self.avoidance_dir = 0.0

        # Phản xạ tránh va chạm nhẹ với hai bên hông:
        side_bias = 0.0
        if self.min_left_dist < 0.35:
            side_bias -= 0.35 * (0.35 - self.min_left_dist) / 0.35
        if self.min_right_dist < 0.35:
            side_bias += 0.35 * (0.35 - self.min_right_dist) / 0.35

        # Lực đẩy ảo tránh xâm nhập Keep-out Zone
        keepout_bias = 0.0
        for z in self.zones:
            if z.get('type') == 'KEEP_OUT':
                prox = self.get_zone_proximity(self.current_x, self.current_y, z)
                if prox < 0.45:
                    zx = float(z.get('x', 0.0) or 0.0)
                    zy = float(z.get('y', 0.0) or 0.0)
                    angle_to_zone = math.atan2(zy - self.current_y, zx - self.current_x)
                    repulse_yaw = angle_to_zone + math.pi
                    ang_diff_rep = math.atan2(math.sin(repulse_yaw - self.current_yaw), math.cos(repulse_yaw - self.current_yaw))
                    rep_urgency = (0.45 - prox) / 0.45
                    keepout_bias += math.copysign(1.25 * rep_urgency, ang_diff_rep)

        desired_yaw = target_yaw + avoidance_offset + side_bias + keepout_bias
        angle_diff = desired_yaw - self.current_yaw
        angle_diff = math.atan2(math.sin(angle_diff), math.cos(angle_diff))

        # 5. Áp dụng Giới Hạn Tốc Độ (Speed Zone) - Tốc độ an toàn giúp LiDAR quét nét ổn định
        max_allowed_linear = 0.22
        if speed_limit is not None:
            max_allowed_linear = min(max_allowed_linear, speed_limit)
            if self.last_speed_zone_log_id != speed_limit:
                self.last_speed_zone_log_id = speed_limit
                self.get_logger().info(f"[SPEED ZONE] Giới hạn hiệu lực {speed_limit:.2f} m/s")
        elif self.last_speed_zone_log_id is not None:
            self.get_logger().info(f"[NORMAL ZONE] Khôi phục tốc độ {max_allowed_linear:.2f} m/s")
            self.last_speed_zone_log_id = None

        # 6. Tính toán vận tốc mượt mà (Smooth Velocity Profile)
        # Nếu robot xâm nhập sâu vào Keep-out Zone -> Lùi xe thoát ngay lập tức
        is_in_keepout = active_zone and active_zone.get('type') == 'KEEP_OUT'
        if is_in_keepout:
            self.get_logger().error(f"[XÂM NHẬP VÙNG CẤM] Robot đang ở trong '{active_zone.get('name')}', kích hoạt lùi khẩn cấp!")
            target_linear = -0.10
            target_angular = 0.60
        elif self.min_front_dist < d_stop:
            target_linear = 0.0
            turn_dir = self.avoidance_dir if self.avoidance_dir != 0.0 else (1.0 if angle_diff > 0 else -1.0)
            target_angular = 0.50 * turn_dir
        else:
            if abs(angle_diff) > 0.95:
                heading_factor = 0.15
            else:
                heading_factor = max(0.20, math.cos(angle_diff))
            
            clearance_factor = max(0.25, min(1.0, (self.min_front_dist - d_stop) / (d_safe - d_stop)))
            target_linear = max_allowed_linear * heading_factor * clearance_factor
            target_angular = max(min(1.35 * angle_diff, 0.85), -0.85)

        # 7. Phát hiện sự cố dừng trong No-Stop Zone
        if active_zone and active_zone.get('type') == 'NO_STOP':
            if abs(self.cmd_linear_x) < 0.03 and self.min_front_dist > 0.40:
                if self.no_stop_stop_detected == 0.0:
                    self.no_stop_stop_detected = now
                elif now - self.no_stop_stop_detected > 2.0:
                    self.zone_violation_msg = f"Cảnh báo: Robot dừng trong No-Stop Zone '{active_zone.get('name')}'"
                    if now - self.last_log_time > 2.0:
                        self.get_logger().warn(f"[VI PHẠM NO-STOP] {self.zone_violation_msg}")
            else:
                self.no_stop_stop_detected = 0.0
                self.zone_violation_msg = None
        else:
            self.no_stop_stop_detected = 0.0
            self.zone_violation_msg = None

        # Bộ lọc thông thấp (EMA) chống giật và bảo vệ vật lý robot
        alpha_lin = 0.35
        alpha_ang = 0.40
        self.cmd_linear_x = (1.0 - alpha_lin) * self.cmd_linear_x + alpha_lin * target_linear
        self.cmd_linear_x = max(-max_allowed_linear, min(max_allowed_linear, self.cmd_linear_x))
        self.cmd_angular_z = (1.0 - alpha_ang) * self.cmd_angular_z + alpha_ang * target_angular

        cmd = Twist()
        cmd.linear.x = float(self.cmd_linear_x)
        cmd.angular.z = float(self.cmd_angular_z)

        self.cmd_pub.publish(cmd)
        self.publish_joint_states(cmd.linear.x, cmd.angular.z)

    def publish_stop(self):
        self.cmd_linear_x = 0.0
        self.cmd_angular_z = 0.0
        cmd = Twist()
        cmd.linear.x = 0.0
        cmd.angular.z = 0.0
        self.cmd_pub.publish(cmd)
        self.publish_joint_states(0.0, 0.0)

def main(args=None):
    rclpy.init(args=args)
    navigator = AutonomousNavigator()
    try:
        rclpy.spin(navigator)
    except KeyboardInterrupt:
        navigator.publish_stop()
    finally:
        navigator.destroy_node()
        rclpy.shutdown()

if __name__ == '__main__':
    main()

