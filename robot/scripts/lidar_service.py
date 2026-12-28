"""
Dịch vụ LiDAR SLAM & Tự hành (Autonomous Navigation) cho HC-Robot trên Raspberry Pi 5.
- Tự động nhận diện RPLiDAR A1M8 (/dev/ttyUSB* hoặc by-id CP2102)
- Dựng bản đồ 2D Occupancy Grid sắc nét (thuật toán Raytracing tự làm sạch vùng trống)
- Bộ điều khiển Tự hành (Autonomous Navigation Engine): nhận tọa độ mục tiêu từ Web Admin,
  tự động tính hướng, né vật cản thời gian thực qua LiDAR và điều khiển động cơ qua MQTT.
"""

import asyncio
import glob
import json
import logging
import math
import os
from pathlib import Path
import threading
import time
from typing import TYPE_CHECKING, Any, Dict, List, Optional
from unicodedata import normalize
from uuid import uuid4

import serial

if TYPE_CHECKING:
    import uvicorn
    from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
    from fastapi.middleware.cors import CORSMiddleware
    from pydantic import BaseModel
    HAS_FASTAPI = True
else:
    try:
        import uvicorn
        from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
        from fastapi.middleware.cors import CORSMiddleware
        from pydantic import BaseModel
        HAS_FASTAPI = True
    except ImportError:
        HAS_FASTAPI = False
        uvicorn = None
        FastAPI = None
        WebSocket = None
        WebSocketDisconnect = Exception
        CORSMiddleware = None
        BaseModel = object

logging.basicConfig(level=logging.INFO, format="[%(asctime)s] [%(levelname)s] [LiDAR-SLAM] %(message)s")
logger = logging.getLogger("RPLidarSLAM")

ROBOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MAPS_DIR = os.path.join(ROBOT_DIR, "maps")
WORKFLOWS_DIR = os.path.join(ROBOT_DIR, "workflows")
os.makedirs(MAPS_DIR, exist_ok=True)
os.makedirs(WORKFLOWS_DIR, exist_ok=True)

import sys
if ROBOT_DIR not in sys.path:
    sys.path.insert(0, ROBOT_DIR)

from scripts.pi_battery_estimator import PiBatteryEstimator  # noqa: E402
from scripts.pi_power_monitor import PiPowerMonitor  # noqa: E402
from scripts.pi_network_status import BandwidthLimit, NetworkStatus  # noqa: E402
from scripts.wifi_adapter import snapshot as wifi_adapter_status  # noqa: E402
from scripts.wifi_heatmap import PoseSampler, WifiHeatmap  # noqa: E402
from scripts.wifi_watchdog import split_terse  # noqa: E402
from scripts.zone_geometry import polygon_geometry  # noqa: E402
from scripts.nav_planner import PlanGrid, plan_path, point_in_zone, zones_of_type  # noqa: E402
from scripts.ros_map_io import load_ros_map_yaml, read_ros_map_info  # noqa: E402


class SavedNameConflict(ValueError):
    pass


def find_rplidar_port() -> str:
    """Tự động tìm kiếm cổng Serial của RPLiDAR A1M8 (ưu tiên CP2102 UART Bridge)."""
    by_id_matches = glob.glob("/dev/serial/by-id/*CP2102*") + glob.glob("/dev/serial/by-id/*Silicon_Labs*")
    if by_id_matches:
        real_path = os.path.realpath(by_id_matches[0])
        logger.info(f"Tìm thấy RPLiDAR qua by-id: {by_id_matches[0]} -> {real_path}")
        return real_path

    env_port = os.getenv("LIDAR_PORT")
    if env_port and os.path.exists(env_port):
        return env_port

    for p in ["/dev/ttyUSB0", "/dev/ttyUSB1", "/dev/ttyUSB2", "/dev/ttyACM0"]:
        if os.path.exists(p):
            return p

    return "/dev/ttyUSB0"


class RPLidarSLAMCore:
    """Quản lý phần cứng RPLiDAR A1M8 và bản đồ lưới 2D Occupancy Grid."""

    def __init__(self, port: Optional[str] = None, baudrate: int = 115200):
        self.port = port or find_rplidar_port()
        self.baudrate = baudrate
        self.ser: Optional[serial.Serial] = None
        self.is_connected = False
        self.is_running = False
        self.last_error = ""
        self.last_scan_time = 0.0
        self.last_scan_points = 0
        self.scan_hz = 0.0

        self.device_info = {
            "port": self.port,
            "model": "RPLiDAR A1M8",
            "firmware": "1.29",
            "hardware": "7",
            "serialnumber": "CP2102_A1M8",
            "health": "Good",
        }

        self._lock = threading.Lock()
        self._latest_scans: List[Dict[str, Any]] = []
        self._scan_thread: Optional[threading.Thread] = None

        # Occupancy Grid: 800x800 ô × 0.025m (2.5cm/pixel) => 20m × 20m
        self.grid_width = 800
        self.grid_height = 800
        self.resolution = 0.025
        self.origin_x = -10.0
        self.origin_y = -10.0
        self.grid_data = [-1] * (self.grid_width * self.grid_height)
        # Hit-counter: Xác nhận vật thể cố định ngay từ tia quét đầu tiên (không cần chờ tường)
        self.grid_hits = [0] * (self.grid_width * self.grid_height)
        self.wall_hit_confirm = 1
        self.wall_clear_hits = 8
        self.wall_hit_cap = 12
        self.occupied_count = 0
        self.known_cells: Dict[int, int] = {}
        self._ws_cycle = 0
        self._encoder_cpr = float(os.getenv("HCROBOT_ENCODER_CPR", "330.0"))
        # Same measured diameter / optional calibration as the ROS odom bridge.
        self._wheel_radius = float(os.getenv("HCROBOT_WHEEL_RADIUS", "0.0325"))
        if not math.isfinite(self._wheel_radius) or self._wheel_radius <= 0:
            raise ValueError("HCROBOT_WHEEL_RADIUS must be a positive radius in meters")
        self._wheel_sep = float(os.getenv("HCROBOT_WHEEL_BASE", "0.17"))
        self._encoder_signs = {
            "m1": float(os.getenv("HCROBOT_ENCODER_M1_SIGN", "1")),
            "m2": float(os.getenv("HCROBOT_ENCODER_M2_SIGN", "1")),
            "m3": float(os.getenv("HCROBOT_ENCODER_M3_SIGN", "1")),
            "m4": float(os.getenv("HCROBOT_ENCODER_M4_SIGN", "1")),
        }
        self._prev_left_ticks: Optional[float] = None
        self._prev_right_ticks: Optional[float] = None

        # Hai che do tach biet:
        # - MAPPING: LaserScan duoc phep cap nhat occupancy grid.
        # - NAVIGATION: giu nguyen snapshot da luu; scan chi dung de dinh vi,
        #   tranh vat can va hien thi, tuyet doi khong ve de len ban do goc.
        self.map_mode = "MAPPING"
        self.is_map_locked = False
        self.static_grid_data: Optional[List[int]] = None
        self.active_map_name: Optional[str] = None

        # SLAM noi bo tren Pi (scan matching + raytracing) rat nang voi CPython:
        # chay trong thread doc serial se lam LiDAR bi don goi khi quay. Khi
        # SLAM Toolbox (laptop) dang nhan scan qua WS ?consumer=ros2 thi map noi
        # bo khong duoc dung, nen tat di. HCROBOT_PI_INTERNAL_SLAM=auto|on|off.
        self.internal_slam_policy = os.getenv("HCROBOT_PI_INTERNAL_SLAM", "auto").strip().lower()
        # Định vị liên tục khi tự hành: khớp mỗi vòng scan vào map tĩnh đã khóa.
        # Đặt HCROBOT_NAV_SCAN_LOCALIZE=0 nếu Pi quá tải (LiDAR bị dồn gói).
        self.nav_scan_localize = os.getenv("HCROBOT_NAV_SCAN_LOCALIZE", "1").strip() != "0"
        self.external_slam_consumers = 0

        # Trạng thái Robot
        self.robot_x = 0.0
        self.robot_y = 0.0
        self.robot_yaw = 0.0
        self.linear_velocity = 0.0
        self.angular_velocity = 0.0
        self.status = "IDLE"

        # Tự hành (Autonomous Navigation)
        self.active_goal: Optional[Dict[str, float]] = None
        self.nav_thread: Optional[threading.Thread] = None
        self.is_navigating = False
        # Vung chuc nang tu Web Admin (KEEP_OUT / SPEED_ZONE / NO_STOP) va duong di A* hien tai
        self.nav_zones: List[Dict[str, Any]] = []
        self.nav_path: List[tuple] = []
        self.nav_path_index = 0
        self._nav_replan = False

        # Frontier Exploration
        self.is_exploring = False
        self._explore_thread: Optional[threading.Thread] = None
        self.explored_frontiers: List[tuple] = []  # danh sách frontier đã thăm

        # Static Overlay Map (floor plan cứng)
        self._overlay_grid: List[int] = []          # grid vật cản cứng (100/0/-1)
        self._overlay_waypoints: List[Dict] = []    # POI có tên
        self._overlay_zones: List[Dict] = []        # Vùng đặc biệt (no-go, lobby...)
        self._overlay_active = False

        # Chế độ Layout Cứng Cố Định (3x5m) & Mở sương mù (Fog of War)
        self.fixed_layout_active = False
        self.fixed_wall_indices: set = set()
        self.room_bounds: Optional[Dict[str, float]] = None
        self.fog_of_war_mode = False

        # Workflow execution
        self.active_workflow: Optional[Dict] = None
        self.is_workflow_running = False
        self.workflow_step_index = 0
        self.workflow_progress: Dict[str, Any] = {}

        # Direct Motor Control via Raspberry Pi 5 L298N (GPIO 17, 27, 22, 23)
        self.pi_motor: Any = None
        self.esp32_reader: Any = None
        self.safety: Any = None

        # Hệ thống An toàn Vật cản LiDAR (360-degree Continuous Distance Buffer & Fail-Safe)
        self.angle_distances: List[float] = [99.0] * 360
        self.angle_timestamps: List[float] = [0.0] * 360
        self.front_safety_distance = 0.35   # Ngưỡng phanh khẩn cấp phía trước: <= 35cm
        self.rear_safety_distance = 0.30    # Ngưỡng phanh khẩn cấp phía sau: <= 30cm
        self.current_motion_cmd = "stop"
        self._safety_thread: Optional[threading.Thread] = None
        self.last_safety_alert: str = ""
        # Hysteresis Lock cho thuật toán né vật cản an toàn (chống rung lắc trái-phải)
        self.avoidance_locked_dir: Optional[str] = None
        self.avoidance_steps: int = 0
        # Cầu nối MQTT (gắn từ robot/main.py) và chống spam cảnh báo kẹt
        self.mqtt_bridge: Any = None
        self._last_stuck_alert_at: float = 0.0
        self._job_lock = threading.RLock()
        self._job_cancel = threading.Event()
        self._job_epoch = 0
        self._motion_thread = None
        self._pending_estop = False

    def reset_map(self):
        """Xóa trắng bản đồ 2D về trạng thái ban đầu và đưa vị trí robot về gốc."""
        with self._lock:
            self.grid_data = [-1] * (self.grid_width * self.grid_height)
            self.grid_hits = [0] * (self.grid_width * self.grid_height)
            self.occupied_count = 0
            self.known_cells = {}
            self._prev_left_ticks = None
            self._prev_right_ticks = None
            self.static_grid_data = None
            self.active_map_name = None
            self.map_mode = "MAPPING"
            self.is_map_locked = False
            self.fixed_layout_active = False
            self.fixed_wall_indices = set()
            self.room_bounds = None
            self.fog_of_war_mode = False
            self.robot_x = 0.0
            self.robot_y = 0.0
            self.robot_yaw = 0.0
            self.status = "IDLE"
            self.linear_velocity = 0.0
            self.angular_velocity = 0.0
            self.is_exploring = False
            self.explored_frontiers = []
        self.stop_navigation()
        logger.info("🧹 Đã làm sạch bản đồ 2D Occupancy Grid và đặt lại vị trí Robot về (0,0)")

    def save_map(self, name: str = "default_map", *, overwrite: bool = False) -> Dict[str, Any]:
        """Lưu bản đồ 2D Occupancy Grid ra file JSON (Web Admin) và chuẩn ROS 2 / Nav2 (.yaml + .pgm)."""
        safe_name = "".join(c for c in name if c.isalnum() or c in ("_", "-")).strip() or "map"
        json_path = os.path.join(MAPS_DIR, f"{safe_name}.json")
        yaml_path = os.path.join(MAPS_DIR, f"{safe_name}.yaml")
        pgm_path = os.path.join(MAPS_DIR, f"{safe_name}.pgm")

        with self._lock:
            grid_copy = list(self.grid_data)
            w = self.grid_width
            h = self.grid_height
            res = self.resolution
            ox = self.origin_x
            oy = self.origin_y
            pose = {"x": round(self.robot_x, 3), "y": round(self.robot_y, 3), "yaw": round(self.robot_yaw, 1)}

        occupied_count = sum(1 for v in grid_copy if v == 100)
        free_count = sum(1 for v in grid_copy if v == 0)
        unknown_count = sum(1 for v in grid_copy if v < 0)

        # Lưu bản đồ ngay khi có bất kỳ dữ liệu quét nào từ LiDAR (vật cản hoặc vùng trống, không bắt buộc tìm tường)
        if (occupied_count + free_count) < 1:
            raise ValueError("Từ chối lưu bản đồ rỗng vì chưa nhận được dữ liệu tia quét nào từ LiDAR.")

        # 1. Lưu file JSON cho Web Admin
        payload = {
            "name": safe_name,
            "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "width": w,
            "height": h,
            "resolution": res,
            "origin_x": ox,
            "origin_y": oy,
            "robot_pose": pose,
            "grid_data": grid_copy,
            "statistics": {
                "occupied_cells": occupied_count,
                "free_cells": free_count,
                "unknown_cells": unknown_count,
            },
        }
        # 2. Lưu file PGM (P5 binary) theo chuẩn ROS 2 Nav2 Map Server
        # ROS 2 coordinate: y=0 là hàng đáy (origin_y).
        # Ảnh PGM: hàng 0 là đỉnh trên cùng, nên cần duyệt y từ (h - 1) xuống 0.
        pgm_header = f"P5\n{w} {h}\n255\n".encode("ascii")
        pgm_data = bytearray(w * h)
        idx = 0
        for y in range(h - 1, -1, -1):
            row_offset = y * w
            for x in range(w):
                val = grid_copy[row_offset + x]
                if val == 100:       # Vật cản -> Màu đen (0)
                    pgm_data[idx] = 0
                elif val == 0:       # Vùng trống -> Màu trắng (254)
                    pgm_data[idx] = 254
                else:                # Chưa rõ (-1) -> Màu xám (205)
                    pgm_data[idx] = 205
                idx += 1

        # 3. Lưu file YAML metadata cho ROS 2 Nav2 map_server
        yaml_content = f"""image: {safe_name}.pgm
mode: trinary
resolution: {res}
origin: [{ox}, {oy}, 0.0]
negate: 0
occupied_thresh: 0.65
free_thresh: 0.196
"""
        # free_thresh phải < (255-205)/255 = 0.19608: ô chưa biết ghi màu 205,
        # với 0.25 map_server/Nav2 sẽ coi vùng chưa quét là đường trống.
        # Luu xong la ket thuc mapping. Tu thoi diem nay grid_data la ban do
        # tinh; LaserScan van tiep tuc chay de tranh vat can nhung khong duoc
        # sua cac cell nua.
        with self._lock:
            if not overwrite:
                name_key = normalize("NFC", safe_name).casefold()
                for filename in os.listdir(MAPS_DIR):
                    stem, extension = os.path.splitext(filename)
                    if extension.lower() in {".yaml", ".pgm", ".json"} and normalize("NFC", stem).casefold() == name_key:
                        raise SavedNameConflict(f"Tên bản đồ '{safe_name}' đã tồn tại. Hãy chọn tên khác.")

            written_paths = []
            try:
                for path, content in (
                    (json_path, json.dumps(payload, indent=2).encode("utf-8")),
                    (pgm_path, pgm_header + pgm_data),
                    (yaml_path, yaml_content.encode("utf-8")),
                ):
                    with open(path, "wb" if overwrite else "xb") as file:
                        written_paths.append(path)
                        file.write(content)
            except OSError as exc:
                if not overwrite:
                    for path in written_paths:
                        os.unlink(path)
                if isinstance(exc, FileExistsError):
                    raise SavedNameConflict(f"Tên bản đồ '{safe_name}' đã tồn tại. Hãy chọn tên khác.") from exc
                raise
            self.static_grid_data = list(grid_copy)
            self.active_map_name = safe_name
            self.map_mode = "NAVIGATION"
            self.is_map_locked = True

        logger.info(f"💾 Đã lưu bản đồ '{safe_name}' thành công: JSON, YAML & PGM ({occupied_count} ô vật cản, {free_count} ô trống)")
        return {
            "name": safe_name,
            "json_path": json_path,
            "yaml_path": yaml_path,
            "pgm_path": pgm_path,
            "occupied_cells": occupied_count,
            "free_cells": free_count,
        }

    def _read_map_file(self, safe_name: str) -> Optional[Dict[str, Any]]:
        """Đọc map theo thứ tự: .json (lidar_service / web) rồi .yaml+.pgm (SLAM Toolbox).

        Trả về dict có width/height/resolution/origin_x/origin_y/grid_data hợp lệ,
        hoặc None nếu không có file đọc được.
        """
        json_path = os.path.join(MAPS_DIR, f"{safe_name}.json")
        yaml_path = os.path.join(MAPS_DIR, f"{safe_name}.yaml")

        if os.path.exists(json_path):
            try:
                with open(json_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                # Một số file cũ (vd. phong_3x5m) lưu lưới dưới khóa "data".
                grid = data.get("grid_data") or data.get("data") or []
                w, h = int(data.get("width", 0)), int(data.get("height", 0))
                if w > 0 and h > 0 and len(grid) == w * h:
                    data["grid_data"] = grid
                    return data
                logger.warning(
                    f"File {json_path} không có lưới hợp lệ ({len(grid)} ô, cần {w}x{h}); thử .yaml/.pgm"
                )
            except Exception as e:
                logger.warning(f"Lỗi đọc {json_path}: {e}; thử .yaml/.pgm")

        if os.path.exists(yaml_path):
            try:
                data = load_ros_map_yaml(yaml_path)
                logger.info(f"📂 Nạp map ROS 2 '{safe_name}' từ .yaml/.pgm ({data['width']}x{data['height']})")
                return data
            except Exception as e:
                logger.error(f"Lỗi đọc map ROS 2 {yaml_path}: {e}")

        logger.warning(f"Không tìm thấy file bản đồ '{safe_name}' (.json hoặc .yaml/.pgm) trong {MAPS_DIR}")
        return None

    def load_map(self, name: str) -> bool:
        """Nạp bản đồ đã lưu (.json hoặc .yaml/.pgm của SLAM Toolbox) vào bộ nhớ runtime."""
        safe_name = "".join(c for c in name if c.isalnum() or c in ("_", "-")).strip()
        data = self._read_map_file(safe_name)
        if data is None:
            return False

        try:
            with self._lock:
                self.grid_width = data.get("width", 800)
                self.grid_height = data.get("height", 800)
                self.resolution = data.get("resolution", 0.025)
                self.origin_x = data.get("origin_x", -10.0)
                self.origin_y = data.get("origin_y", -10.0)
                self.grid_data = list(data["grid_data"])
                self.grid_hits = [
                    self.wall_clear_hits if v == 100 else 0 for v in self.grid_data
                ]
                self._rebuild_known_cells()
                self.static_grid_data = list(self.grid_data)
                self.active_map_name = safe_name
                self.map_mode = "NAVIGATION"
                self.is_map_locked = True
                pose = data.get("robot_pose", {})
                self.robot_x = pose.get("x", 0.0)
                self.robot_y = pose.get("y", 0.0)
                self.robot_yaw = pose.get("yaw", 0.0)

            logger.info(f"📂 Đã nạp bản đồ '{safe_name}' vào SLAM core thành công!")
            return True
        except Exception as e:
            logger.error(f"Lỗi khi nạp bản đồ '{safe_name}': {e}")
            return False

    def list_saved_maps(self) -> List[Dict[str, Any]]:
        """Lấy danh sách các bản đồ đã lưu."""
        maps = []
        if not os.path.exists(MAPS_DIR):
            return maps

        for fname in sorted(os.listdir(MAPS_DIR)):
            if fname.endswith(".json"):
                fpath = os.path.join(MAPS_DIR, fname)
                try:
                    with open(fpath, "r", encoding="utf-8") as f:
                        data = json.load(f)
                    maps.append({
                        "name": data.get("name", fname.replace(".json", "")),
                        "created_at": data.get("created_at", ""),
                        "width": data.get("width", 200),
                        "height": data.get("height", 200),
                        "resolution": data.get("resolution", 0.025),
                        "statistics": data.get("statistics", {}),
                        "has_ros2_yaml": os.path.exists(os.path.join(MAPS_DIR, fname.replace(".json", ".yaml"))),
                    })
                except Exception:
                    pass

        # Map chỉ có .yaml/.pgm (lưu từ SLAM Toolbox) vẫn nạp được qua load_map().
        json_stems = {f[:-5] for f in os.listdir(MAPS_DIR) if f.endswith(".json")}
        for fname in sorted(os.listdir(MAPS_DIR)):
            stem = fname[:-5]
            if not fname.endswith(".yaml") or stem in json_stems:
                continue
            if not os.path.exists(os.path.join(MAPS_DIR, f"{stem}.pgm")):
                continue
            try:
                info = read_ros_map_info(os.path.join(MAPS_DIR, fname))
            except Exception:
                continue
            maps.append({
                "name": stem,
                "created_at": "",
                "width": info["width"],
                "height": info["height"],
                "resolution": info["resolution"],
                "statistics": {},
                "has_ros2_yaml": True,
                "source": "ros2_yaml",
            })
        return maps

    def delete_map(self, name: str) -> bool:
        """Xóa bản đồ đã lưu."""
        safe_name = "".join(c for c in name if c.isalnum() or c in ("_", "-")).strip()
        deleted = False
        for ext in (".json", ".yaml", ".pgm"):
            p = os.path.join(MAPS_DIR, f"{safe_name}{ext}")
            if os.path.exists(p):
                try:
                    os.remove(p)
                    deleted = True
                except Exception:
                    pass
        return deleted

    def _world_to_grid(self, x: float, y: float):
        gx = int((x - self.origin_x) / self.resolution)
        gy = int((y - self.origin_y) / self.resolution)
        return gx, gy

    def _rebuild_known_cells(self) -> None:
        known: Dict[int, int] = {}
        occupied = 0
        for idx, value in enumerate(self.grid_data):
            if value == -1:
                continue
            known[idx] = value
            if value == 100:
                occupied += 1
        self.known_cells = known
        self.occupied_count = occupied

    def _set_cell(self, idx: int, value: int) -> None:
        old = self.grid_data[idx]
        if old == value:
            return
        if old == 100:
            self.occupied_count = max(0, self.occupied_count - 1)
        if value == 100:
            self.occupied_count += 1
        self.grid_data[idx] = value
        if value == -1:
            self.known_cells.pop(idx, None)
        else:
            self.known_cells[idx] = value

    def _grid_sparse_payload(self) -> Dict[str, List[int]]:
        occ: List[int] = []
        free: List[int] = []
        for idx, value in self.known_cells.items():
            if value == 100:
                occ.append(idx)
            elif value == 0:
                free.append(idx)
        return {"occ": occ, "free": free}

    def _compute_scan_match_score(
        self,
        raw_batch: List[Dict],
        robot_x: float,
        robot_y: float,
        robot_yaw: float,
        grid_snapshot: List[int],
    ) -> float:
        """
        Tính điểm khớp (likelihood score) giữa scan và map hiện tại.
        raw_batch: list of {"angle": float, "distance": float}
        Trả về tỷ lệ [0..1] các điểm chuyển đổi từ raw khớp với ô vật cản (100) trên map.
        """
        if not raw_batch or not grid_snapshot:
            return 0.0

        hit = 0
        total = 0
        ox, oy = self.origin_x, self.origin_y
        res = self.resolution
        gw, gh = self.grid_width, self.grid_height

        for pt in raw_batch:
            dist = pt["distance"]
            if dist < 0.12 or dist > 8.0:
                continue
            heading = (pt["angle"] + robot_yaw) % 360.0
            rad = math.radians(heading)
            wx = robot_x + dist * math.cos(rad)
            wy = robot_y + dist * math.sin(rad)
            gx = int((wx - ox) / res)
            gy = int((wy - oy) / res)
            total += 1
            if 0 <= gx < gw and 0 <= gy < gh:
                idx = gy * gw + gx
                if grid_snapshot[idx] == 100:
                    hit += 2  # chính xác
                else:
                    # Kiểm tra 8 lân cận (kernel mềm)
                    for nx_, ny_ in (
                        (gx-1,gy),(gx+1,gy),(gx,gy-1),(gx,gy+1),
                        (gx-1,gy-1),(gx+1,gy-1),(gx-1,gy+1),(gx+1,gy+1),
                    ):
                        if 0 <= nx_ < gw and 0 <= ny_ < gh:
                            if grid_snapshot[ny_ * gw + nx_] == 100:
                                hit += 1
                                break

        return hit / max(total * 2, 1)

    def internal_slam_enabled(self) -> bool:
        """SLAM noi bo chi chay khi khong co SLAM Toolbox nhan scan (hoac bi ep bat/tat)."""
        if self.internal_slam_policy == "off":
            return False
        if self.internal_slam_policy == "on" or self.is_exploring:
            # Frontier exploration doc grid noi bo nen luon can SLAM noi bo.
            return True
        return self.external_slam_consumers <= 0

    def _is_turn_command(self) -> bool:
        cmd = (self.current_motion_cmd or "stop").split(":")[0]
        return cmd in (
            "left", "right", "a", "d",
            "forward_left", "forward_right", "backward_left", "backward_right",
            "wa", "wd", "sa", "sd",
        )

    def _is_straight_motion(self, delta_left: float = 0.0, delta_right: float = 0.0) -> bool:
        if self._is_turn_command():
            return False
        cmd = (self.current_motion_cmd or "stop").split(":")[0]
        if cmd in ("forward", "backward", "w", "s"):
            return True
        # Hai bên bánh cùng chiều (cùng tiến hoặc cùng lùi) thì không được cộng yaw.
        return (delta_left * delta_right) > 0.0

    def _encoder_side_ticks(self, encoders: Dict[str, Any]):
        m1 = encoders.get("m1", {}) or {}
        m2 = encoders.get("m2", {}) or {}
        m3 = encoders.get("m3", {}) or {}
        m4 = encoders.get("m4", {}) or {}
        left_ticks = (
            self._encoder_signs["m1"] * float(m1.get("ticks", 0))
            + self._encoder_signs["m2"] * float(m2.get("ticks", 0))
        ) / 2.0
        right_ticks = (
            self._encoder_signs["m3"] * float(m3.get("ticks", 0))
            + self._encoder_signs["m4"] * float(m4.get("ticks", 0))
        ) / 2.0
        return left_ticks, right_ticks

    def _apply_encoder_odometry(
        self,
        encoders: Dict[str, Any],
        dt: float,
        update_yaw: bool = True,
    ) -> None:
        """Cập nhật x/y từ encoder; khóa yaw khi đang đi thẳng/lùi."""
        if not isinstance(encoders, dict) or dt <= 0.0 or dt > 1.0:
            return
        try:
            left_ticks, right_ticks = self._encoder_side_ticks(encoders)
        except (TypeError, ValueError):
            return

        if self._prev_left_ticks is None or self._prev_right_ticks is None:
            self._prev_left_ticks = left_ticks
            self._prev_right_ticks = right_ticks
            return

        delta_left_ticks = left_ticks - self._prev_left_ticks
        delta_right_ticks = right_ticks - self._prev_right_ticks
        self._prev_left_ticks = left_ticks
        self._prev_right_ticks = right_ticks

        max_ticks = self._encoder_cpr * 2.0
        if abs(delta_left_ticks) > max_ticks or abs(delta_right_ticks) > max_ticks:
            return

        dist_per_tick = (2.0 * math.pi * self._wheel_radius) / self._encoder_cpr
        delta_left = delta_left_ticks * dist_per_tick
        delta_right = delta_right_ticks * dist_per_tick
        delta_s = (delta_left + delta_right) / 2.0
        allow_yaw = update_yaw and not self._is_straight_motion(delta_left, delta_right)
        delta_yaw_rad = (delta_right - delta_left) / self._wheel_sep if allow_yaw else 0.0

        yaw_rad = math.radians(self.robot_yaw)
        mid_yaw = yaw_rad + delta_yaw_rad / 2.0
        self.robot_x += delta_s * math.cos(mid_yaw)
        self.robot_y += delta_s * math.sin(mid_yaw)
        if allow_yaw:
            self.robot_yaw = (self.robot_yaw + math.degrees(delta_yaw_rad)) % 360.0

    def _match_scan_to_map(
        self,
        raw_batch: List[Dict],
        init_x: float,
        init_y: float,
        init_yaw: float,
        lock_yaw: bool = False,
    ):
        """
        Likelihood Field Scan Matching (ICP-lite).
        Tìm pose (x, y, yaw) tốt nhất trong vùng lân cận bằng grid search 2 bước.

        Khi đi thẳng/lùi (lock_yaw=True) chỉ dịch x/y, không được xoay góc.
        """
        with self._lock:
            occupied = self.occupied_count
            grid_snap = self.grid_data

        if occupied < 80 or not raw_batch:
            return init_x, init_y, init_yaw

        init_score = self._compute_scan_match_score(raw_batch, init_x, init_y, init_yaw, grid_snap)
        coarse_yaw_steps = (0.0,) if lock_yaw else (-5.0, -2.5, 0.0, 2.5, 5.0)
        fine_yaw_steps = (0.0,) if lock_yaw else (-1.0, -0.5, 0.0, 0.5, 1.0)

        # Bước 1: Coarse search
        best_x, best_y, best_yaw = init_x, init_y, init_yaw
        best_score = init_score
        for dx in (-0.20, -0.15, -0.10, -0.05, 0.0, 0.05, 0.10, 0.15, 0.20):
            for dy in (-0.20, -0.15, -0.10, -0.05, 0.0, 0.05, 0.10, 0.15, 0.20):
                for dyaw in coarse_yaw_steps:
                    s = self._compute_scan_match_score(
                        raw_batch,
                        init_x + dx, init_y + dy,
                        (init_yaw + dyaw) % 360.0,
                        grid_snap,
                    )
                    if s > best_score:
                        best_score = s
                        best_x, best_y = init_x + dx, init_y + dy
                        best_yaw = (init_yaw + dyaw) % 360.0

        # Bước 2: Fine search quanh kết quả coarse
        fine_x, fine_y, fine_yaw = best_x, best_y, best_yaw
        fine_score = best_score
        for dx in (-0.04, -0.03, -0.02, -0.01, 0.0, 0.01, 0.02, 0.03, 0.04):
            for dy in (-0.04, -0.03, -0.02, -0.01, 0.0, 0.01, 0.02, 0.03, 0.04):
                for dyaw in fine_yaw_steps:
                    s = self._compute_scan_match_score(
                        raw_batch,
                        best_x + dx, best_y + dy,
                        (best_yaw + dyaw) % 360.0,
                        grid_snap,
                    )
                    if s > fine_score:
                        fine_score = s
                        fine_x, fine_y = best_x + dx, best_y + dy
                        fine_yaw = (best_yaw + dyaw) % 360.0

        dist_moved = math.hypot(fine_x - init_x, fine_y - init_y)
        delta_yaw_abs = abs((fine_yaw - init_yaw + 180) % 360 - 180)
        max_yaw = 0.01 if lock_yaw else 3.0
        if fine_score > init_score * 1.08 and dist_moved < 0.25 and delta_yaw_abs < max_yaw:
            logger.debug(
                f"[ScanMatch] ✅ Score {init_score:.3f}→{fine_score:.3f} "
                f"Δx={fine_x-init_x:+.3f}m Δy={fine_y-init_y:+.3f}m Δyaw={fine_yaw-init_yaw:+.1f}°"
            )
            return fine_x, fine_y, fine_yaw

        return init_x, init_y, init_yaw

    def init_fixed_layout_3x5m(self, name: str = "phong_3x5m") -> Dict[str, Any]:
        """
        Khởi tạo layout phòng cứng 3m x 5m cố định chuẩn xác:
        - Chiều ngang (Trục X): 3.0m (từ -1.5m đến +1.5m)
        - Chiều dọc (Trục Y): 5.0m (từ -2.5m đến +2.5m)
        - 4 bức tường xung quanh cố định 100% (không bao giờ bị xóa đè)
        - Vùng xám bên ngoài giữ nguyên không đổi (-1)
        - Bên trong phòng hoạt động theo cơ chế Fog of War: robot đi đến đâu mở map đến đó
        """
        with self._lock:
            self.grid_data = [-1] * (self.grid_width * self.grid_height)
            self.grid_hits = [0] * (self.grid_width * self.grid_height)
            self.fixed_wall_indices = set()
            self.room_bounds = {"x_min": -1.5, "x_max": 1.5, "y_min": -2.5, "y_max": 2.5}
            self.fixed_layout_active = True
            self.fog_of_war_mode = True
            self.robot_x = 0.0
            self.robot_y = 0.0
            self.robot_yaw = 0.0
            self.status = "IDLE"
            self.map_mode = "MAPPING"
            self.is_map_locked = False

            min_gx, min_gy = self._world_to_grid(-1.5, -2.5)
            max_gx, max_gy = self._world_to_grid(1.5, 2.5)

            # Vẽ 4 bức tường xung quanh dày 2 ô
            for gx in range(min_gx, max_gx + 1):
                for dgy in (0, 1):
                    for gy in (min_gy + dgy, max_gy - dgy):
                        if 0 <= gx < self.grid_width and 0 <= gy < self.grid_height:
                            idx = gy * self.grid_width + gx
                            self.grid_data[idx] = 100
                            self.grid_hits[idx] = self.wall_hit_cap
                            self.fixed_wall_indices.add(idx)

            for gy in range(min_gy, max_gy + 1):
                for dgx in (0, 1):
                    for gx in (min_gx + dgx, max_gx - dgx):
                        if 0 <= gx < self.grid_width and 0 <= gy < self.grid_height:
                            idx = gy * self.grid_width + gx
                            self.grid_data[idx] = 100
                            self.grid_hits[idx] = self.wall_hit_cap
                            self.fixed_wall_indices.add(idx)

            # Mở sàn trống ban đầu quanh tâm robot (0, 0) bán kính 0.5m
            cgx, cgy = self._world_to_grid(0.0, 0.0)
            for dy in range(-20, 21):
                for dx in range(-20, 21):
                    if dx * dx + dy * dy <= 400:
                        gx = cgx + dx
                        gy = cgy + dy
                        if 0 <= gx < self.grid_width and 0 <= gy < self.grid_height:
                            idx = gy * self.grid_width + gx
                            if idx not in self.fixed_wall_indices:
                                self.grid_data[idx] = 0

            self._rebuild_known_cells()

        logger.info(f"🏢 Đã khởi tạo Layout Cứng 3m x 5m thành công ({len(self.fixed_wall_indices)} ô tường cứng)!")
        res = self.save_map(name, overwrite=True)
        with self._lock:
            self.map_mode = "MAPPING"
            self.is_map_locked = False
        return res

    def _update_grid_from_scan(self, rx: float, ry: float, scan_points: List[Dict[str, Any]]):
        """
        Thuật toán Raytracing có cơ chế tự làm sạch và hỗ trợ Layout Cứng 3x5m:
        - Nếu ở chế độ Fixed Layout 3x5m:
          1. 4 bức tường xung quanh được bảo vệ vĩnh viễn, không bao giờ bị xóa đè.
          2. Vùng xám bên ngoài không bao giờ bị mở rộng ra ngoài phạm vi 3x5m.
          3. Robot đi đến đâu mở map đến đó (mở sàn trống quanh robot và trong tầm nhìn gần).
        - Nếu ở chế độ tự do: Raytracing Bresenham tự động cập nhật như bình thường.
        """
        if self.is_map_locked or self.map_mode != "MAPPING":
            return

        gx_robot, gy_robot = self._world_to_grid(rx, ry)

        # ── Chế độ Fog of War / Fixed Layout 3x5m ──────────────────────
        if getattr(self, "fixed_layout_active", False):
            bounds = getattr(self, "room_bounds", None) or {"x_min": -1.5, "x_max": 1.5, "y_min": -2.5, "y_max": 2.5}
            fixed_walls = getattr(self, "fixed_wall_indices", set())

            # 1. Đi đến đâu mở map đến đó: Mở sáng footprint / vết di chuyển quanh robot (bán kính 0.45m)
            trail_radius = 0.45
            clear_cells = int(trail_radius / self.resolution)
            for dy in range(-clear_cells, clear_cells + 1):
                for dx in range(-clear_cells, clear_cells + 1):
                    if dx * dx + dy * dy <= clear_cells * clear_cells:
                        cgx = gx_robot + dx
                        cgy = gy_robot + dy
                        if 0 <= cgx < self.grid_width and 0 <= cgy < self.grid_height:
                            cidx = cgy * self.grid_width + cgx
                            if cidx not in fixed_walls:
                                cwx = self.origin_x + cgx * self.resolution
                                cwy = self.origin_y + cgy * self.resolution
                                if bounds["x_min"] + 0.05 <= cwx <= bounds["x_max"] - 0.05 and bounds["y_min"] + 0.05 <= cwy <= bounds["y_max"] - 0.05:
                                    self._set_cell(cidx, 0)

            # 2. Xử lý tia quét LiDAR bên trong khung phòng
            for pt in scan_points:
                ox, oy = self._world_to_grid(pt["x"], pt["y"])
                dx = abs(ox - gx_robot)
                dy = abs(oy - gy_robot)
                sx = 1 if gx_robot < ox else -1
                sy = 1 if gy_robot < oy else -1
                err = dx - dy
                curr_x, curr_y = gx_robot, gy_robot
                max_steps = 300
                step = 0

                while step < max_steps:
                    step += 1
                    if 0 <= curr_x < self.grid_width and 0 <= curr_y < self.grid_height:
                        idx = curr_y * self.grid_width + curr_x
                        cwx = self.origin_x + curr_x * self.resolution
                        cwy = self.origin_y + curr_y * self.resolution

                        # Nếu chạm biên ngoài 3x5m -> dừng tia ngay lập tức (không vẽ ra ngoài)
                        if cwx < bounds["x_min"] - 0.05 or cwx > bounds["x_max"] + 0.05 or cwy < bounds["y_min"] - 0.05 or cwy > bounds["y_max"] + 0.05:
                            break

                        # Nếu chạm tường cứng của layout -> dừng tia ngay lập tức, KHÔNG XÓA TƯỜNG CỨNG
                        if idx in fixed_walls:
                            break

                        if curr_x == ox and curr_y == oy:
                            # Vật cản bên trong phòng (ví dụ đồ vật, người)
                            if bounds["x_min"] + 0.08 <= cwx <= bounds["x_max"] - 0.08 and bounds["y_min"] + 0.08 <= cwy <= bounds["y_max"] - 0.08:
                                hits = min(self.grid_hits[idx] + 1, self.wall_hit_cap)
                                self.grid_hits[idx] = hits
                                if hits >= self.wall_hit_confirm:
                                    self._set_cell(idx, 100)
                            break
                        else:
                            # Tia quét đi qua bên trong phòng -> mở thành màu trắng (0)
                            if bounds["x_min"] + 0.05 <= cwx <= bounds["x_max"] - 0.05 and bounds["y_min"] + 0.05 <= cwy <= bounds["y_max"] - 0.05:
                                if self.grid_data[idx] == 100 and idx not in fixed_walls:
                                    self.grid_hits[idx] = max(self.grid_hits[idx] - 1, 0)
                                    if self.grid_hits[idx] <= 0:
                                        self._set_cell(idx, 0)
                                elif self.grid_data[idx] != 100:
                                    self.grid_hits[idx] = 0
                                    self._set_cell(idx, 0)

                    if curr_x == ox and curr_y == oy:
                        break

                    e2 = 2 * err
                    if e2 > -dy:
                        err -= dy
                        curr_x += sx
                    if e2 < dx:
                        err += dx
                        curr_y += sy
            return

        # ── Chế độ Mapping tự do thông thường ─────────────────────────
        for pt in scan_points:
            ox, oy = self._world_to_grid(pt["x"], pt["y"])

            dx = abs(ox - gx_robot)
            dy = abs(oy - gy_robot)
            sx = 1 if gx_robot < ox else -1
            sy = 1 if gy_robot < oy else -1
            err = dx - dy

            curr_x, curr_y = gx_robot, gy_robot
            max_steps = 600
            step = 0

            while step < max_steps:
                step += 1
                if 0 <= curr_x < self.grid_width and 0 <= curr_y < self.grid_height:
                    idx = curr_y * self.grid_width + curr_x
                    if curr_x == ox and curr_y == oy:
                        hits = min(self.grid_hits[idx] + 2, self.wall_hit_cap)
                        self.grid_hits[idx] = max(hits, 2)
                        self._set_cell(idx, 100)
                        break
                    else:
                        # Tia xuyên qua: ô tường đã xác nhận cần nhiều miss mới bị xóa.
                        if self.grid_data[idx] == 100:
                            self.grid_hits[idx] = max(self.grid_hits[idx] - 1, 0)
                            if self.grid_hits[idx] <= 0:
                                self._set_cell(idx, 0)
                        else:
                            self.grid_hits[idx] = 0
                            self._set_cell(idx, 0)

                if curr_x == ox and curr_y == oy:
                    break

                e2 = 2 * err
                if e2 > -dy:
                    err -= dy
                    curr_x += sx
                if e2 < dx:
                    err += dx
                    curr_y += sy

    def connect(self, force: bool = False) -> bool:
        """Mở cổng Serial và bắt tay với RPLiDAR A1M8 có cơ chế auto-reset khi đơ/treo."""
        if not force and self.is_connected and self.ser and self.ser.is_open:
            return True

        self.stop()
        self.port = find_rplidar_port()

        try:
            logger.info(f"🔌 Mở cổng Serial {self.port} tốc độ {self.baudrate} baud...")
            self.ser = serial.Serial(self.port, self.baudrate, timeout=0.08)
            # Khởi động motor bằng chân DTR (DTR = False cấp nguồn quay motor trên RPLiDAR A1)
            self.ser.dtr = False
            self.ser.rts = False
            time.sleep(0.15)

            # STOP chuỗi quét cũ
            self.ser.write(b"\xa5\x25")
            time.sleep(0.08)
            self.ser.reset_input_buffer()
            self.ser.reset_output_buffer()

            # Thử GET_HEALTH (0xA5 0x52)
            self.ser.write(b"\xa5\x52")
            time.sleep(0.08)
            desc_health = self.ser.read(7)

            # Nếu cảm biến bị đơ hoặc lỗi sau rung lắc/sụt áp, gửi lệnh RESET (0xA5 0x40)
            if len(desc_health) < 7 or desc_health[:2] != b"\xa5\x5a":
                logger.warning(f"⚠️ Cảm biến {self.port} không phản hồi GET_HEALTH. Gửi mã RESET phần cứng (0xA5 0x40)...")
                self.ser.write(b"\xa5\x40")
                time.sleep(1.2)  # RPLiDAR A1 reboot mất ~1.0 - 1.2s
                self.ser.reset_input_buffer()
                self.ser.reset_output_buffer()
                self.ser.dtr = False
                time.sleep(0.1)
                self.ser.write(b"\xa5\x25")
                time.sleep(0.08)
                self.ser.reset_input_buffer()
                self.ser.write(b"\xa5\x52")
                time.sleep(0.08)
                desc_health = self.ser.read(7)

            if len(desc_health) != 7 or desc_health[:2] != b"\xa5\x5a":
                raw_hex = desc_health.hex().upper() or "EMPTY"
                raise RuntimeError(
                    "RPLiDAR không phản hồi lệnh GET_HEALTH "
                    f"(descriptor={raw_hex}). Kiểm tra cáp 4-pin/nguồn motor LiDAR."
                )

            if len(desc_health) == 7 and desc_health[:2] == b"\xa5\x5a":
                health_data = self.ser.read(3)
                if len(health_data) >= 3:
                    h_status = health_data[0]
                    self.device_info["health"] = "Good" if h_status == 0 else f"Warning({h_status})"
                    logger.info(f"🩺 RPLiDAR Health Status: {self.device_info['health']}")

            # GET_INFO (0xA5 0x50)
            self.ser.write(b"\xa5\x50")
            time.sleep(0.08)
            desc_info = self.ser.read(7)
            if len(desc_info) == 7 and desc_info[:2] == b"\xa5\x5a":
                info = self.ser.read(20)
                if len(info) >= 20:
                    self.device_info["model"] = f"RPLiDAR A1M8 (Model {info[0]})"
                    self.device_info["firmware"] = f"{info[2]}.{info[1]}"
                    self.device_info["hardware"] = f"{info[3]}"
                    self.device_info["serialnumber"] = info[4:].hex().upper()

            self.is_connected = True
            self.last_error = ""
            logger.info(f"✅ Đã kết nối RPLiDAR A1M8 trên {self.port}! Model: {self.device_info['model']}, Firmware: {self.device_info['firmware']}")
            return True

        except Exception as e:
            self.is_connected = False
            self.last_error = str(e)
            self.device_info["health"] = "Error: no sensor response"
            logger.error(f"❌ Lỗi kết nối {self.port}: {e}")
            return False

    def start_scanning(self):
        """Bật Thread thu thập tia quét thời gian thực."""
        if self.is_running and self._scan_thread and self._scan_thread.is_alive():
            return
        if not self.is_connected and not self.connect():
            return

        self.is_running = True
        self.last_error = ""
        self.last_scan_time = 0.0
        self.last_scan_points = 0
        self.scan_hz = 0.0
        with self._lock:
            self._latest_scans = []
        self._scan_thread = threading.Thread(target=self._scan_loop, daemon=True)
        self._scan_thread.start()
        if not self._safety_thread or not self._safety_thread.is_alive():
            self._safety_thread = threading.Thread(target=self._safety_watchdog_loop, daemon=True)
            self._safety_thread.start()
        logger.info("🚀 Luồng quét LiDAR SLAM & Safety Watchdog đã sẵn sàng")

    def stop(self):
        self.is_running = False
        if self.ser and self.ser.is_open:
            try:
                self.ser.write(b"\xa5\x25")
                self.ser.close()
            except Exception:
                pass
        self.ser = None
        self.is_connected = False

    def _scan_loop(self):
        """Vòng lặp bóc tách 5-byte packet chuẩn RPLiDAR có watchdog tự phục hồi."""
        try:
            if not self.ser or not self.ser.is_open:
                return

            self.ser.write(b"\xa5\x20")
            time.sleep(0.08)
            self.ser.read(7)  # Bỏ qua descriptor 7-byte

            buf = bytearray()
            current_scan_batch = []
            last_packet_time = time.time()
            last_imu_update_time = time.time()  # Thời điểm cập nhật IMU cuối
            stall_retries = 0

            while self.is_running and self.ser and self.ser.is_open:
                chunk = self.ser.read(512)
                now = time.time()

                # ── Encoder + IMU odometry ────────────────────────────────────
                # Encoder cập nhật x/y. Yaw chỉ đổi khi đang quay; đi thẳng thì khóa góc.
                # Chạy cả ở NAVIGATION: tự hành trên Pi cần vị trí đo thật, không ước đoán.
                esp_reader = getattr(self, "esp32_reader", None)
                if esp_reader is not None:
                    snap = None
                    if hasattr(esp_reader, "latest"):
                        snap = esp_reader.latest()
                    dt = now - last_imu_update_time
                    if snap is not None and dt > 0.0:
                        with self._lock:
                            has_imu = bool(
                                snap.mpu_available and snap.yaw_rate_dps is not None
                            )
                            turning = self._is_turn_command()
                            if getattr(snap, "encoders", None):
                                # Encoder tick la luy ke nen van ap dung duoc khi loop bi
                                # tre; yaw lay tu gyro neu co, tranh cong 2 lan khi quay.
                                self._apply_encoder_odometry(
                                    snap.encoders, min(dt, 1.0),
                                    update_yaw=turning and not has_imu,
                                )
                            if (
                                turning
                                and has_imu
                                and dt < 0.5
                                and abs(snap.yaw_rate_dps) > 2.0
                            ):
                                self.robot_yaw = (self.robot_yaw + snap.yaw_rate_dps * dt) % 360.0
                last_imu_update_time = now
                # ─────────────────────────────────────────────────────────────

                if not chunk:
                    # WATCHDOG: Nếu không có dữ liệu > 2.0s (do sụt áp động cơ, brownout hoặc sensor đơ)
                    if now - last_packet_time > 2.0:
                        stall_retries += 1
                        self.last_error = (
                            f"RPLiDAR không phát dữ liệu scan trong {now - last_packet_time:.1f}s "
                            f"(watchdog {stall_retries}/3)"
                        )
                        logger.warning(
                            f"⚠️ [LiDAR Watchdog] Mất luồng dữ liệu {now - last_packet_time:.1f}s "
                            f"(lần {stall_retries}/3). Kích hoạt soft-reset STOP & SCAN..."
                        )
                        try:
                            self.ser.write(b"\xa5\x25")
                            time.sleep(0.06)
                            self.ser.reset_input_buffer()
                            self.ser.reset_output_buffer()
                            self.ser.dtr = False
                            time.sleep(0.04)
                            self.ser.write(b"\xa5\x20")
                            time.sleep(0.06)
                            self.ser.read(7)
                            buf.clear()
                            last_packet_time = time.time()
                        except Exception as ex:
                            logger.error(f"Lỗi soft-reset LiDAR: {ex}")

                        if stall_retries >= 3:
                            logger.error("🚨 [LiDAR Watchdog] Tín hiệu gián đoạn quá 6s, thực hiện tái kết nối Serial toàn phần...")
                            # connect(force=True) calls stop(), therefore preserve the
                            # requested running state or this scan thread exits while
                            # the API misleadingly still reports a successful connect.
                            should_keep_running = self.is_running
                            reconnected = self.connect(force=True)
                            self.is_running = bool(should_keep_running and reconnected)
                            stall_retries = 0
                            last_packet_time = time.time()
                            if self.ser and self.ser.is_open:
                                self.ser.write(b"\xa5\x20")
                                time.sleep(0.06)
                                self.ser.read(7)

                    time.sleep(0.005)
                    continue

                buf.extend(chunk)

                while len(buf) >= 5:
                    b0 = buf[0]
                    b1 = buf[1]
                    s = b0 & 0x01
                    not_s = (b0 >> 1) & 0x01

                    # Kiểm tra tính toàn vẹn gói tin
                    if s == not_s or not (b1 & 0x01):
                        buf.pop(0)
                        continue

                    packet = buf[:5]
                    del buf[:5]

                    # Nhận được packet hợp lệ: reset watchdog
                    last_packet_time = time.time()
                    stall_retries = 0

                    is_new_scan = (s == 1)
                    quality = packet[0] >> 2
                    angle_q6 = (packet[1] >> 1) | (packet[2] << 7)
                    raw_angle = angle_q6 / 64.0
                    # 1. Bù góc lắp đặt (mặc định 180° do dây cáp RPLiDAR quay về phía sau xe)
                    cw_angle = (raw_angle + float(os.environ.get("HCROBOT_LIDAR_OFFSET", "180.0"))) % 360.0

                    # 2. Đổi chiều quay từ chuẩn RPLiDAR Clockwise (CW) → CCW hình học / ROS:
                    # 0°: Tiến (+X), 90°: Trái (+Y), 180°: Lùi (-X), 270°: Phải (-Y)
                    ccw_angle = (360.0 - cw_angle) % 360.0
                    distance_q2 = packet[3] | (packet[4] << 8)
                    dist_m = (distance_q2 / 4.0) / 1000.0

                    # 3. Lọc tia khoảng cách hợp lệ (12cm → 12m)
                    if 0.12 <= dist_m <= 12.0:
                        # Cập nhật buffer khoảng cách 360° (dùng cho safety watchdog)
                        deg = int(round(ccw_angle)) % 360
                        now_ts = time.time()
                        self.angle_distances[deg] = dist_m
                        self.angle_timestamps[deg] = now_ts

                        # Tính tọa độ world theo pose hiện tại (sẽ được recompute sau scan matching)
                        heading = (ccw_angle + self.robot_yaw) % 360.0
                        rad = math.radians(heading)
                        x = self.robot_x + dist_m * math.cos(rad)
                        y = self.robot_y + dist_m * math.sin(rad)

                        current_scan_batch.append({
                            "angle": round(ccw_angle, 1),
                            "distance": round(dist_m, 2),
                            "x": round(x, 2),
                            "y": round(y, 2),
                            "quality": quality,
                        })

                    # 4. Xử lý khi hoàn thành nguyên 1 vòng quét 360°
                    if (is_new_scan and len(current_scan_batch) >= 60) or len(current_scan_batch) >= 720:
                        # ── Scan Matching: sửa pose trước khi vẽ map ──────────────────
                        # Chỉ match khi MAPPING để không làm sai vị trí khi navigation
                        raw_batch = [
                            {"angle": p["angle"], "distance": p["distance"]}
                            for p in current_scan_batch
                        ]
                        internal_slam = self.internal_slam_enabled()
                        # NAVIGATION: map đã khóa nên khớp scan vào map tĩnh để định vị
                        # liên tục; không có bước này pose chỉ là encoder+gyro, trôi dần
                        # và xe "đi xuyên tường" trên map dù đường A* đúng.
                        nav_localize = (
                            self.nav_scan_localize
                            and self.map_mode == "NAVIGATION"
                            and self.is_map_locked
                        )
                        if (self.map_mode == "MAPPING" and internal_slam) or nav_localize:
                            corrected_x, corrected_y, corrected_yaw = self._match_scan_to_map(
                                raw_batch,
                                self.robot_x,
                                self.robot_y,
                                self.robot_yaw,
                                lock_yaw=not self._is_turn_command(),
                            )
                        else:
                            corrected_x = self.robot_x
                            corrected_y = self.robot_y
                            corrected_yaw = self.robot_yaw

                        # Tính lại toạ độ scan points với pose đã sửa bởi scan matching
                        corrected_batch = []
                        for p in current_scan_batch:
                            h2 = (p["angle"] + corrected_yaw) % 360.0
                            r2 = math.radians(h2)
                            corrected_batch.append({
                                "angle": p["angle"],
                                "distance": p["distance"],
                                "x": round(corrected_x + p["distance"] * math.cos(r2), 2),
                                "y": round(corrected_y + p["distance"] * math.sin(r2), 2),
                                "quality": p["quality"],
                            })
                        # ────────────────────────────────────────────────────────────

                        with self._lock:
                            if self.map_mode == "MAPPING" or nav_localize:
                                self.robot_x = corrected_x
                                self.robot_y = corrected_y
                                self.robot_yaw = corrected_yaw
                            self._latest_scans = corrected_batch
                            now_scan = time.time()
                            if self.last_scan_time > 0:
                                dt_scan = now_scan - self.last_scan_time
                                if 0.02 <= dt_scan <= 3.0:
                                    inst_hz = 1.0 / dt_scan
                                    self.scan_hz = inst_hz if self.scan_hz <= 0 else (0.7 * self.scan_hz + 0.3 * inst_hz)
                            self.last_scan_time = now_scan
                            self.last_scan_points = len(self._latest_scans)
                            self.last_error = ""
                            if internal_slam:
                                self._update_grid_from_scan(corrected_x, corrected_y, corrected_batch)
                        current_scan_batch.clear()



        except Exception as e:
            logger.error(f"Lỗi scan loop: {e}")
            self.last_error = f"Lỗi scan loop: {e}"
            self.is_connected = False
            self.is_running = False

    def get_obstacle_distance(self, angle_min: int, angle_max: int, max_age: float = 0.8) -> float:
        """
        Tìm khoảng cách vật cản gần nhất trong cung góc [angle_min, angle_max] (hỗ trợ qua mốc 0°).
        Chỉ tính các tia quét tươi trong vòng max_age giây.
        """
        now = time.time()
        min_d = 99.0
        if angle_min <= angle_max:
            deg_range = range(angle_min, angle_max + 1)
        else:
            deg_range = list(range(angle_min, 360)) + list(range(0, angle_max + 1))

        for deg in deg_range:
            if now - self.angle_timestamps[deg] <= max_age:
                d = self.angle_distances[deg]
                if 0.10 <= d < min_d:
                    min_d = d
        return min_d

    def safety_clearances_cm(self, max_age: float = 0.6):
        """Body-edge clearances for obstacle_safety; None when the LiDAR is not live."""
        now = time.time()
        if not self.is_running or not self.last_scan_time or now - self.last_scan_time > 1.0:
            return None
        from lidar_safety import body_clearances_cm
        return body_clearances_cm(self.angle_distances, self.angle_timestamps, now, max_age)

    def get_front_distance(self) -> float:
        """Khoảng cách vật cản phía trước mặt (góc mở ±45°: từ 315° qua 0° tới 45°)."""
        return self.get_obstacle_distance(315, 45)

    def get_rear_distance(self) -> float:
        """Khoảng cách vật cản phía sau xe (góc mở ±45°: từ 135° tới 225°)."""
        return self.get_obstacle_distance(135, 225)

    def get_left_distance(self) -> float:
        """Khoảng cách vật cản bên trái xe (45° tới 135°)."""
        return self.get_obstacle_distance(45, 135)

    def get_right_distance(self) -> float:
        """Khoảng cách vật cản bên phải xe (225° tới 315°)."""
        return self.get_obstacle_distance(225, 315)

    def _fused_side_distances_m(self) -> Dict[str, float]:
        """Hợp nhất khoảng cách vật cản 4 phía (mét): lấy giá trị gần hơn giữa LiDAR và Sonar ESP32."""
        fused = {
            "front": self.get_front_distance(),
            "rear": self.get_rear_distance(),
            "left": self.get_left_distance(),
            "right": self.get_right_distance(),
        }
        esp_reader = getattr(self, "esp32_reader", None)
        if esp_reader is not None:
            try:
                snap = esp_reader.latest()
                if snap is not None and snap.age_seconds() <= 1.0 and isinstance(snap.distances, dict):
                    for side in ("front", "rear", "left", "right"):
                        cm_val = snap.distances.get(side)
                        if isinstance(cm_val, (int, float)) and cm_val > 0:
                            fused[side] = min(fused[side], float(cm_val) / 100.0)
            except Exception:
                pass
        return fused

    def _safety_watchdog_loop(self):
        """Thread giám sát an toàn phần cứng (25Hz): Tự động ngắt motor nếu có vật cản gần."""
        while self.is_running:
            try:
                cmd = self.current_motion_cmd
                if cmd in ("forward", "w", "forward_left", "forward_right", "wa", "wd"):
                    front_d = self.get_front_distance()
                    if front_d < self.front_safety_distance:
                        logger.warning(
                            f"🚨 [WATCHDOG PHANH KHẨN CẤP] Vật cản trước mặt cách {front_d*100:.1f}cm "
                            f"(< {self.front_safety_distance*100:.0f}cm)! DỪNG MOTOR NGAY!"
                        )
                        self._brake()
                        self.status = "OBSTACLE_STOP"
                        self.last_safety_alert = f"🚨 PHANH KHẨN CẤP: Vật cản trước mặt {front_d*100:.1f}cm (< 35cm)!"

                elif cmd in ("backward", "s", "backward_left", "backward_right", "sa", "sd"):
                    rear_d = self.get_rear_distance()
                    if rear_d < self.rear_safety_distance:
                        logger.warning(
                            f"🚨 [WATCHDOG PHANH KHẨN CẤP] Vật cản sau xe cách {rear_d*100:.1f}cm "
                            f"(< {self.rear_safety_distance*100:.0f}cm)! DỪNG MOTOR NGAY!"
                        )
                        self._brake()
                        self.status = "OBSTACLE_STOP"
                        self.last_safety_alert = f"🚨 PHANH KHẨN CẤP: Vật cản sau xe {rear_d*100:.1f}cm (< 30cm)!"
                else:
                    self.last_safety_alert = ""
                    if self.status == "OBSTACLE_STOP":
                        self.status = "IDLE"
            except Exception as e:
                logger.error(f"Lỗi safety watchdog: {e}")
            time.sleep(0.04)

    def get_latest_scans(self) -> List[Dict[str, Any]]:
        with self._lock:
            return list(self._latest_scans)

    def get_grid_map(self) -> Dict[str, Any]:
        with self._lock:
            # Khi đang ở NAVIGATION mode (map đã lock/lưu), trả về static_grid_data
            # để frontend luôn thấy toàn bộ layout cố định thay vì chỉ vùng LiDAR vừa quét.
            display_grid = (
                list(self.static_grid_data)
                if self.is_map_locked and self.static_grid_data
                else list(self.grid_data)
            )
            return {
                "width": self.grid_width,
                "height": self.grid_height,
                "resolution": self.resolution,
                "origin_x": self.origin_x,
                "origin_y": self.origin_y,
                "grid_data": display_grid,
            }

    @property
    def emergency_stopped(self):
        return self._pending_estop or getattr(self.mqtt_bridge, "emergency_stopped", False) is True

    def cancel_motion(self, emergency=False):
        """Called also from the MQTT thread. Never wait for a worker or the broker here."""
        with self._job_lock:
            self._job_epoch += 1
            self._job_cancel.set()
            self.is_navigating = self.is_exploring = False
            if self.is_workflow_running:
                self.workflow_progress["status"] = "STOPPED"
            self.is_workflow_running = False
            self.active_workflow = None
            self.linear_velocity = self.angular_velocity = 0.0
            self.current_motion_cmd = "stop"
            self.status = "EMERGENCY_STOPPED" if emergency or self.emergency_stopped else "IDLE"

    def _start_job(self, target, name):
        with self._job_lock:
            if self.emergency_stopped or (self._motion_thread and self._motion_thread.is_alive()):
                return False
            self._job_epoch += 1
            self._job_cancel.clear()
            self.is_exploring = name == "EXPLORING"
            self.is_navigating = name == "NAVIGATING"
            self.is_workflow_running = name == "WORKFLOW_RUNNING"
            self.status = name
            self._motion_thread = threading.Thread(
                target=self._run_job, args=(target,), name=name, daemon=True)
            self._motion_thread.start()
            return True

    def _run_job(self, target):
        try:
            target()
        except Exception:
            logger.exception("Pi motion worker failed")
            self.status = "MOTION_FAILED"
        finally:
            if not self._job_cancel.is_set():
                try:
                    if not self._brake():
                        self.status = "STOP_UNCONFIRMED"
                except Exception:
                    self.status = "STOP_UNCONFIRMED"
                    logger.exception("Pi motion worker could not confirm braking")
            with self._job_lock:
                self.is_navigating = self.is_exploring = self.is_workflow_running = False
                self.active_goal = self.active_workflow = None
                self.linear_velocity = self.angular_velocity = 0.0
                if self.workflow_progress.get("status") == "RUNNING":
                    self.workflow_progress["status"] = "STOPPED" if self._job_cancel.is_set() else "FAILED"
                if self.emergency_stopped:
                    self.status = "EMERGENCY_STOPPED"

    def _has_live_scan(self):
        return self.is_running and self.last_scan_points > 0 and 0 <= time.time() - self.last_scan_time < 1.0

    def _auto_ready(self):
        if self._job_cancel.is_set() or self.emergency_stopped:
            return False
        if not self._has_live_scan() or not self._has_live_odometry():
            self.status = "SENSOR_UNAVAILABLE"
            self._brake()
            return False
        return True

    def _auto_drive(self, cmd, speed, force=False):
        if not self._auto_ready():
            return False
        if not self.send_motor_command(cmd, force=force, speed=speed, autonomous=True):
            if not self._job_cancel.is_set() and not self.emergency_stopped:
                self.status = "MOTION_FAILED"
            return False
        return True

    def _brake(self):
        """Brake locally even when Mosquitto is down. Standalone LiDAR has no GPIO."""
        self.current_motion_cmd = "stop"
        if self.safety is not None:
            if self.mqtt_bridge is not None:
                return self.mqtt_bridge.brake_local()
            self.safety.stop()
            return True
        if self.pi_motor is not None:
            self.pi_motor.stop()
            return True
        if self.mqtt_bridge is not None:
            return self.mqtt_bridge.publish_motion("stop")
        return False

    def send_motor_command(self, cmd: str, force: bool = False, speed=None, *, autonomous=False) -> bool:
        """Only the Pi motion subscriber may start a motor."""
        cmd_clean = cmd.strip().lower()
        if cmd_clean in ("stop", "x", ""):
            return self._brake()

        if self.emergency_stopped or (autonomous and self._job_cancel.is_set()):
            return False

        # PRE-FLIGHT SAFETY INTERLOCK
        if not force and cmd_clean in ("forward", "w", "forward_left", "forward_right", "wa", "wd"):
            front_d = self.get_front_distance()
            if front_d < self.front_safety_distance:
                logger.warning(
                    f"🛑 [SAFETY INTERLOCK] Khóa tiến! Phía trước có vật cản cách {front_d*100:.1f}cm "
                    f"(< {self.front_safety_distance*100:.0f}cm)"
                )
                self._brake()
                self.status = "OBSTACLE_STOP"
                return False

        if not force and cmd_clean in ("backward", "s", "backward_left", "backward_right", "sa", "sd"):
            rear_d = self.get_rear_distance()
            if rear_d < self.rear_safety_distance:
                logger.warning(
                    f"🛑 [SAFETY INTERLOCK] Khóa lùi! Phía sau có vật cản cách {rear_d*100:.1f}cm "
                    f"(< {self.rear_safety_distance*100:.0f}cm)"
                )
                self._brake()
                self.status = "OBSTACLE_STOP"
                return False

        if autonomous:
            sent = self.mqtt_bridge is not None and self.mqtt_bridge.publish_motion(
                cmd_clean, speed, source="pi_nav")
        else:
            sent = self.mqtt_bridge is not None and self.mqtt_bridge.publish_motion(cmd_clean, speed)
        if not sent:
            if not self._job_cancel.is_set() or not autonomous:
                self._brake()
            return False
        if self.emergency_stopped or (autonomous and self._job_cancel.is_set()):
            return False
        self.current_motion_cmd = cmd_clean
        return True

    def set_nav_zones(self, zones: List[Dict[str, Any]]) -> int:
        """Nhan danh sach vung chuc nang tu Web Admin (thay the toan bo)."""
        clean = []
        for z in zones or []:
            try:
                candidate = {
                    "id": str(z.get("id", "")),
                    "name": str(z.get("name", "")),
                    "type": str(z.get("type", "KEEP_OUT")).upper(),
                    "x": float(z.get("x", 0.0)),
                    "y": float(z.get("y", 0.0)),
                    "width": float(z.get("width", 0.0)),
                    "height": float(z.get("height", 0.0)),
                    "yaw": float(z.get("yaw") or 0.0),
                    "speed_limit": z.get("speed_limit"),
                }
                if z.get("vertices") is not None:
                    candidate.update(polygon_geometry(z["vertices"]))
                clean.append(candidate)
            except (TypeError, ValueError):
                continue
        with self._lock:
            self.nav_zones = clean
        logger.info(f"🧭 Đã nhận {len(clean)} vùng chức năng từ Web Admin")
        return len(clean)

    def _has_live_odometry(self) -> bool:
        """Co encoder ESP32 moi (<1s) thi vi tri do scan_loop cap nhat, khong uoc doan."""
        reader = getattr(self, "esp32_reader", None)
        snap = reader.latest() if reader is not None and hasattr(reader, "latest") else None
        if snap is None or not getattr(snap, "encoders", None):
            return False
        received_at = getattr(snap, "received_at", None)
        if received_at is None or not 0 <= time.monotonic() - received_at < 1.0:
            return False
        try:
            return all(math.isfinite(float(snap.encoders[k]["ticks"])) for k in ("m1", "m2", "m3", "m4"))
        except (KeyError, TypeError, ValueError):
            return False

    def plan_route(self, target_x: float, target_y: float):
        """Lap duong A* tu vi tri hien tai toi dich tren ban do tinh + vung cam. Tra (path, message)."""
        with self._lock:
            grid = self.static_grid_data if self.is_map_locked and self.static_grid_data else self.grid_data
            grid = list(grid)
            w, h, res = self.grid_width, self.grid_height, self.resolution
            ox, oy = self.origin_x, self.origin_y
            start = (self.robot_x, self.robot_y)
            keepout = zones_of_type(self.nav_zones, "KEEP_OUT")
        if not any(v == 100 for v in grid):
            # Chua co ban do: chi di thang + ne phan xa nhu truoc.
            return [(target_x, target_y)], "Pi chưa nạp bản đồ: đi thẳng tới đích, chỉ né vật cản bằng LiDAR."
        pg = PlanGrid(grid, w, h, res, ox, oy, keepout_zones=keepout)
        return plan_path(pg, start, (target_x, target_y))

    def navigate_to(self, target_x: float, target_y: float, speed: Optional[int] = None, linear_speed: Optional[float] = None) -> Dict[str, Any]:
        """Lap duong di tranh tuong/vung cam roi bat dau tu hanh. Tra ket qua cho Web."""
        epoch = self._job_epoch
        if self.emergency_stopped or (self._motion_thread and self._motion_thread.is_alive()):
            return {"ok": False, "message": "Đang khóa E-STOP hoặc tác vụ cũ chưa dừng."}
        if not self._has_live_odometry() or not self._has_live_scan():
            return {"ok": False, "message": "Cần dữ liệu encoder và LiDAR mới để tự hành."}
        for zone in self.nav_zones:
            ztype = zone["type"]
            if ztype == "KEEP_OUT" and point_in_zone(target_x, target_y, zone):
                return {"ok": False, "message": f"Điểm đích nằm trong vùng cấm vào '{zone['name']}'."}
            if ztype == "NO_STOP" and point_in_zone(target_x, target_y, zone):
                return {"ok": False, "message": f"Điểm đích nằm trong vùng cấm dừng '{zone['name']}'."}

        t0 = time.time()
        path, message = self.plan_route(target_x, target_y)
        if path is None:
            logger.warning(f"🚫 Không lập được đường tới ({target_x:.2f}, {target_y:.2f}): {message}")
            return {"ok": False, "message": message}

        with self._job_lock:
            if epoch != self._job_epoch:
                return {"ok": False, "message": "Đã hủy yêu cầu trong khi lập đường đi."}
            if self.emergency_stopped or (self._motion_thread and self._motion_thread.is_alive()):
                return {"ok": False, "message": "Đang khóa E-STOP hoặc tác vụ cũ chưa dừng."}
            self.nav_speed_pwm = speed if speed is not None else 28
            self.nav_linear_mps = linear_speed if linear_speed is not None else 0.12
            self.nav_path = path
            self.nav_path_index = 0
            self._nav_replan = False
            self.active_goal = {"x": target_x, "y": target_y}
            if not self._start_job(self._navigation_loop, "NAVIGATING"):
                return {"ok": False, "message": "Robot chưa sẵn sàng."}
            self.nav_thread = self._motion_thread
        logger.info(
            f"🎯 BẮT ĐẦU TỰ HÀNH: Đích X={target_x:.2f}m, Y={target_y:.2f}m "
            f"({len(path)} chặng, lập đường {time.time() - t0:.2f}s)"
        )
        return {"ok": True, "message": message, "path": [[round(px, 3), round(py, 3)] for px, py in path]}

    def stop_navigation(self):
        """Dừng tác vụ tự hành ngay lập tức."""
        self.cancel_motion()
        self.nav_path = []
        self.nav_path_index = 0
        self.linear_velocity = self.angular_velocity = 0.0
        self.send_motor_command("stop")

    def _notify_stuck(
        self,
        reason: str,
        source: str = "pi5_nav",
        details: Optional[Dict[str, Any]] = None,
        cooldown_sec: float = 30.0,
    ) -> bool:
        """Gửi cảnh báo robot bị kẹt về Backend -> Admin (ưu tiên MQTT QoS 1, fallback HTTP)."""
        now_mono = time.monotonic()
        if cooldown_sec > 0 and (now_mono - self._last_stuck_alert_at) < cooldown_sec:
            return False
        self._last_stuck_alert_at = now_mono

        pose = {
            "x": round(float(self.robot_x), 3),
            "y": round(float(self.robot_y), 3),
            "yaw": round(float(self.robot_yaw), 1),
        }
        clearances: Dict[str, Any] = dict(details or {})
        try:
            for key, fn in (
                ("front_cm", self.get_front_distance),
                ("rear_cm", self.get_rear_distance),
                ("left_cm", self.get_left_distance),
                ("right_cm", self.get_right_distance),
            ):
                if key not in clearances:
                    d_m = fn()
                    if isinstance(d_m, (int, float)) and d_m < 90.0:
                        clearances[key] = round(d_m * 100.0, 1)
        except Exception:
            pass

        bridge = getattr(self, "mqtt_bridge", None)
        if bridge is not None and hasattr(bridge, "publish_alert"):
            try:
                if bridge.publish_alert("stuck", reason, source=source, pose=pose, details=clearances):
                    return True
            except Exception as exc:
                logger.warning("Không gửi được cảnh báo kẹt qua MQTT (%s); thử HTTP fallback.", exc)

        backend_url = (os.getenv("HCROBOT_BACKEND_URL") or "").strip().rstrip("/")
        if not backend_url:
            return False

        payload_bytes = json.dumps(
            {
                "reason": reason,
                "source": source,
                "pose": pose,
                "details": clearances,
            }
        ).encode("utf-8")

        def _post_http() -> None:
            try:
                import urllib.request

                req = urllib.request.Request(
                    f"{backend_url}/api/v1/operations/robot/stuck-alert",
                    data=payload_bytes,
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=3.0):
                    pass
                logger.info("🚨 Đã gửi cảnh báo robot bị kẹt qua HTTP fallback tới %s", backend_url)
            except Exception as exc:
                logger.warning("Gửi cảnh báo kẹt qua HTTP fallback thất bại: %s", exc)

        threading.Thread(target=_post_http, name="pi-stuck-http", daemon=True).start()
        return True

    def set_pose(self, x: float, y: float, yaw_deg: float, refine: bool = True) -> Dict[str, Any]:
        """
        Dat vi tri ban dau (initial pose) cho robot tren ban do da quet.
        - Dung robot truoc, ghi de pose odometry bang pose nguoi dung chon.
        - refine=True: quet LiDAR hien tai duoc khop voi ban do tinh quanh pose
          vua chon (±0.4m, ±20°) de sua sai so dat tay.
        """
        self.stop_navigation()
        with self._lock:
            self.robot_x = float(x)
            self.robot_y = float(y)
            self.robot_yaw = float(yaw_deg) % 360.0

        result: Dict[str, Any] = {
            "x": round(self.robot_x, 3),
            "y": round(self.robot_y, 3),
            "yaw": round(self.robot_yaw, 1),
            "refined": False,
            "score_before": None,
            "score_after": None,
        }
        if refine:
            result.update(self.localize_pose())
        logger.info(
            f"📍 Đặt vị trí ban đầu: X={result['x']:.2f}m Y={result['y']:.2f}m "
            f"Yaw={result['yaw']:.1f}° (refined={result['refined']})"
        )
        return result

    def localize_pose(
        self,
        xy_radius: float = 0.5,
        yaw_radius: float = 25.0,
        allow_global_fallback: bool = True,
    ) -> Dict[str, Any]:
        """
        Dinh vi lai pose hien tai bang cach khop vong quet LiDAR moi nhat voi
        ban do tinh (grid search 2 buoc quanh pose hien tai; neu diem khop van
        thap < 0.35 nhu khi xe bi be sang cho khac thi tu dong tim toan ban do).
        """
        with self._lock:
            grid_snap = (
                self.static_grid_data
                if self.is_map_locked and self.static_grid_data
                else self.grid_data
            )
            raw_batch = [
                {"angle": p["angle"], "distance": p["distance"]}
                for p in self._latest_scans
            ]
            init_x, init_y, init_yaw = self.robot_x, self.robot_y, self.robot_yaw

        base: Dict[str, Any] = {
            "x": round(init_x, 3),
            "y": round(init_y, 3),
            "yaw": round(init_yaw, 1),
            "refined": False,
            "global_relocalized": False,
            "score_before": None,
            "score_after": None,
        }
        if len(raw_batch) < 60 or not any(v == 100 for v in grid_snap):
            base["message"] = "Chưa có vòng quét LiDAR hoặc bản đồ rỗng, giữ nguyên pose đặt tay."
            return base

        # Grid search ~5000 ung vien: lay mau toi da 180 tia de chay < 2s tren Pi 5.
        stride = max(1, len(raw_batch) // 180)
        raw_batch = raw_batch[::stride]

        score = lambda px, py, pyaw: self._compute_scan_match_score(raw_batch, px, py, pyaw % 360.0, grid_snap)
        init_score = score(init_x, init_y, init_yaw)

        def search(cx, cy, cyaw, xy_step, xy_r, yaw_step, yaw_r, best):
            n_xy = int(round(xy_r / xy_step))
            n_yaw = int(round(yaw_r / yaw_step))
            best_pose, best_score = best
            for i in range(-n_xy, n_xy + 1):
                for j in range(-n_xy, n_xy + 1):
                    for k in range(-n_yaw, n_yaw + 1):
                        px, py, pyaw = cx + i * xy_step, cy + j * xy_step, cyaw + k * yaw_step
                        s = score(px, py, pyaw)
                        if s > best_score:
                            best_pose, best_score = (px, py, pyaw), s
            return best_pose, best_score

        best = ((init_x, init_y, init_yaw), init_score)
        best = search(init_x, init_y, init_yaw, 0.05, xy_radius, 2.5, yaw_radius, best)
        bx, by, byaw = best[0]
        best = search(bx, by, byaw, 0.01, 0.04, 0.5, 2.0, best)
        (fx, fy, fyaw), final_score = best

        base["score_before"] = round(init_score, 3)
        base["score_after"] = round(final_score, 3)

        # Nếu tìm quanh vị trí cũ vẫn khớp kém (< 0.35, ví dụ bị bê sang vị trí khác xa > 50 cm)
        # -> tự động quét tìm lại trên toàn bản đồ!
        if allow_global_fallback and final_score < 0.35:
            global_res = self.relocalize_global(min_accept_score=0.45)
            if global_res.get("refined"):
                global_res["score_before"] = round(init_score, 3)
                return global_res

        # Chi chap nhan khi diem khop tang ro ret, tranh nhay sang vi tri sai.
        if final_score > init_score * 1.05 and final_score > 0.0:
            with self._lock:
                self.robot_x = fx
                self.robot_y = fy
                self.robot_yaw = fyaw % 360.0
            base.update({
                "x": round(fx, 3),
                "y": round(fy, 3),
                "yaw": round(fyaw % 360.0, 1),
                "refined": True,
                "message": "Đã khớp LiDAR với bản đồ và tinh chỉnh vị trí.",
            })
        else:
            base["message"] = "Pose đặt tay đã khớp tốt nhất với bản đồ, không cần chỉnh."
        return base

    def relocalize_global(self, min_accept_score: float = 0.45) -> Dict[str, Any]:
        """Tự tìm lại vị trí robot trên toàn bản đồ tĩnh (dùng khi xe bị bê sang vị trí khác)."""
        with self._lock:
            grid_snap = (
                self.static_grid_data
                if self.is_map_locked and self.static_grid_data
                else self.grid_data
            )
            raw_batch = [
                {"angle": p["angle"], "distance": p["distance"]}
                for p in self._latest_scans
            ]
            w, h, res = self.grid_width, self.grid_height, self.resolution
            ox, oy = self.origin_x, self.origin_y
            init_x, init_y, init_yaw = self.robot_x, self.robot_y, self.robot_yaw

        result: Dict[str, Any] = {
            "x": round(init_x, 3),
            "y": round(init_y, 3),
            "yaw": round(init_yaw, 1),
            "refined": False,
            "global_relocalized": False,
            "score_before": None,
            "score_after": None,
        }
        if len(raw_batch) < 60 or not any(v == 100 for v in grid_snap):
            result["message"] = "Chưa có vòng quét LiDAR hoặc bản đồ rỗng để tìm vị trí toàn bản đồ."
            return result

        # Bước thô: lấy mẫu ô trống (grid == 0) cách nhau ~0.25m & 24 góc (15°/bước) với 72 tia LiDAR
        coarse_step = max(1, int(round(0.25 / max(res, 1e-4))))
        coarse_stride = max(1, len(raw_batch) // 72)
        coarse_rays = raw_batch[::coarse_stride]
        fine_stride = max(1, len(raw_batch) // 180)
        fine_rays = raw_batch[::fine_stride]

        candidates: List[tuple[float, float, float, float]] = []
        for gy in range(coarse_step, h - coarse_step, coarse_step):
            row_off = gy * w
            for gx in range(coarse_step, w - coarse_step, coarse_step):
                if grid_snap[row_off + gx] != 0:
                    continue
                px = ox + (gx + 0.5) * res
                py = oy + (gy + 0.5) * res
                best_yaw = 0.0
                best_s = -1.0
                for deg in range(0, 360, 15):
                    s = self._compute_scan_match_score(coarse_rays, px, py, float(deg), grid_snap)
                    if s > best_s:
                        best_s = s
                        best_yaw = float(deg)
                if best_s > 0.25:
                    candidates.append((best_s, px, py, best_yaw))

        if not candidates:
            result["message"] = "Không tìm thấy vị trí khớp trên toàn bản đồ."
            return result

        # Lấy top-3 vị trí tốt nhất rồi tinh chỉnh 2 bước với 180 tia
        candidates.sort(key=lambda item: item[0], reverse=True)
        top_k = candidates[:3]

        best_pose = (init_x, init_y, init_yaw)
        best_score = self._compute_scan_match_score(fine_rays, init_x, init_y, init_yaw % 360.0, grid_snap)
        result["score_before"] = round(best_score, 3)

        def _refine(cx: float, cy: float, cyaw: float, xy_step: float, xy_r: float, yaw_step: float, yaw_r: float):
            n_xy = int(round(xy_r / xy_step))
            n_yaw = int(round(yaw_r / yaw_step))
            bp = (cx, cy, cyaw)
            bs = self._compute_scan_match_score(fine_rays, cx, cy, cyaw % 360.0, grid_snap)
            for i in range(-n_xy, n_xy + 1):
                for j in range(-n_xy, n_xy + 1):
                    for k in range(-n_yaw, n_yaw + 1):
                        px = cx + i * xy_step
                        py = cy + j * xy_step
                        pyaw = (cyaw + k * yaw_step) % 360.0
                        s = self._compute_scan_match_score(fine_rays, px, py, pyaw, grid_snap)
                        if s > bs:
                            bp, bs = (px, py, pyaw), s
            return bp, bs

        for _, cx, cy, cyaw in top_k:
            (mx, my, myaw), _ = _refine(cx, cy, cyaw, 0.06, 0.18, 3.0, 12.0)
            (fx, fy, fyaw), fs = _refine(mx, my, myaw, 0.02, 0.04, 1.0, 3.0)
            if fs > best_score:
                best_pose, best_score = (fx, fy, fyaw), fs

        result["score_after"] = round(best_score, 3)
        if best_score >= min_accept_score:
            fx, fy, fyaw = best_pose
            with self._lock:
                self.robot_x = fx
                self.robot_y = fy
                self.robot_yaw = fyaw % 360.0
            logger.info(
                "🧭 Tự định vị toàn bản đồ thành công: X=%.2fm Y=%.2fm Yaw=%.1f° (score=%.3f)",
                fx,
                fy,
                fyaw % 360.0,
                best_score,
            )
            result.update({
                "x": round(fx, 3),
                "y": round(fy, 3),
                "yaw": round(fyaw % 360.0, 1),
                "refined": True,
                "global_relocalized": True,
                "message": f"Đã tự tìm lại vị trí trên toàn bản đồ (độ khớp {best_score:.0%}).",
            })
        else:
            result["message"] = (
                f"Chưa đủ độ tin cậy để tự xác nhận vị trí mới (độ khớp {best_score:.0%} < {min_accept_score:.0%})."
            )
        return result

    def _navigation_loop(self):
        """
        Vòng lặp điều khiển Tự hành (Autonomous Navigation Loop):
        1. Đi lần lượt qua các chặng của đường A* (tránh tường trên map + vùng cấm).
        2. LiDAR phía trước (±45°) thấy vật cản mới < 0.40m => dừng, lùi/xoay tránh rồi lập lại đường.
        3. Quay mũi về chặng hiện tại và tiến tới; tới chặng cuối thì dừng (Goal Reached).
        Vị trí chỉ lấy từ encoder/IMU và LiDAR còn hoạt động.
        """
        rate_hz = 10
        dt = 1.0 / rate_hz
        last_progress_pos = (self.robot_x, self.robot_y)
        last_progress_time = time.monotonic()
        consecutive_avoid_count = 0
        stuck_timeout_sec = float(os.getenv("HCROBOT_NAV_STUCK_SEC", "12.0"))
        max_consecutive_avoid = int(os.getenv("HCROBOT_NAV_MAX_AVOID", "6"))

        while self.is_navigating and self.active_goal:
            if not self._auto_ready():
                return
            now_mono = time.monotonic()
            moved_since_check = math.hypot(self.robot_x - last_progress_pos[0], self.robot_y - last_progress_pos[1])
            if moved_since_check >= 0.05:
                last_progress_pos = (self.robot_x, self.robot_y)
                last_progress_time = now_mono
                consecutive_avoid_count = 0
            elif (now_mono - last_progress_time) >= stuck_timeout_sec:
                stuck_reason = (
                    f"Robot đứng yên quá {stuck_timeout_sec:.0f}s (chỉ nhích {moved_since_check * 100:.1f} cm) "
                    f"khi tự hành tới ({self.active_goal['x']:.2f}m, {self.active_goal['y']:.2f}m)."
                )
                logger.error("🚨 %s — DỪNG TỰ HÀNH VÀ BÁO ADMIN!", stuck_reason)
                self.send_motor_command("stop", force=True)
                self.status = "STUCK"
                self.is_navigating = False
                self.active_goal = None
                self.nav_path = []
                self.avoidance_locked_dir = None
                self._notify_stuck(stuck_reason, source="pi5_nav")
                break

            # 0. Lập lại đường sau khi phải né vật cản mới
            if self._nav_replan:
                self._nav_replan = False
                path, message = self.plan_route(self.active_goal["x"], self.active_goal["y"])
                if path is not None:
                    self.nav_path, self.nav_path_index = path, 0
                    logger.info(f"🔁 Lập lại đường đi: {len(path)} chặng")
                else:
                    logger.warning(f"🔁 Không lập lại được đường ({message}), tiếp tục theo đường cũ")

            path = self.nav_path or [(self.active_goal["x"], self.active_goal["y"])]
            idx = min(self.nav_path_index, len(path) - 1)
            gx, gy = path[idx]
            is_final = idx == len(path) - 1

            dx = gx - self.robot_x
            dy = gy - self.robot_y
            dist_to_goal = math.hypot(dx, dy)

            # 1. Tới chặng trung gian: chuyển chặng; tới chặng cuối: Goal Reached
            if not is_final and dist_to_goal < 0.15:
                self.nav_path_index = idx + 1
                continue
            if is_final and dist_to_goal < 0.22:
                if not self._auto_ready():
                    return
                logger.info(f"🏁 ĐÃ ĐẾN ĐÍCH X={gx:.2f}m, Y={gy:.2f}m!")
                if not self._brake():
                    self.status = "MOTION_FAILED"
                    return
                self.status = "GOAL_REACHED"
                self.is_navigating = False
                self.active_goal = None
                self.nav_path = []
                self.avoidance_locked_dir = None
                break

            # 2. Xử lý né vật cản an toàn (hợp nhất LiDAR + Sonar ESP32):
            #    Dừng ngay -> Lùi nhẹ nếu quá sát hoặc 2 bên hẹp -> Quay sang hướng thoáng hơn -> Lập lại đường
            side_dists = self._fused_side_distances_m()
            front_obstacle_dist = side_dists["front"]
            if front_obstacle_dist < 0.40:
                consecutive_avoid_count += 1
                rear_dist = side_dists["rear"]
                left_dist = side_dists["left"]
                right_dist = side_dists["right"]

                if consecutive_avoid_count >= max_consecutive_avoid:
                    stuck_reason = (
                        f"Robot gặp vật cản liên tiếp {consecutive_avoid_count} lần "
                        f"(trước {front_obstacle_dist * 100:.0f} cm) và không tìm được lối thoát."
                    )
                    logger.error("🚨 %s — DỪNG TỰ HÀNH VÀ BÁO ADMIN!", stuck_reason)
                    self.send_motor_command("stop", force=True)
                    self.status = "STUCK"
                    self.is_navigating = False
                    self.active_goal = None
                    self.nav_path = []
                    self.avoidance_locked_dir = None
                    self._notify_stuck(stuck_reason, source="pi5_nav")
                    break

                logger.warning(
                    "⚠️ Phát hiện vật cản trước mặt (%.2fm | sau=%.2fm trái=%.2fm phải=%.2fm)! Dừng để né...",
                    front_obstacle_dist,
                    rear_dist,
                    left_dist,
                    right_dist,
                )
                self.send_motor_command("stop", force=True)

                backed_up = False
                need_backup = front_obstacle_dist < 0.30 or (left_dist < 0.35 and right_dist < 0.35)
                if need_backup and rear_dist > 0.30:
                    logger.info("↩️ Lùi nhẹ 0.30s (phía sau trống %.2fm) để tạo khoảng hở quay đầu...", rear_dist)
                    if not self._auto_drive("backward", force=True, speed=35):
                        return
                    if self._job_cancel.wait(0.30):
                        return
                    self.send_motor_command("stop", force=True)
                    if self._job_cancel.wait(0.08):
                        return
                    backed_up = True
                    # Đọc lại khoảng hở hai bên sau khi đã lùi
                    side_dists = self._fused_side_distances_m()
                    left_dist = side_dists["left"]
                    right_dist = side_dists["right"]

                # Kiểm tra nếu bị vây kín cả 4 phía -> dừng an toàn & báo Admin thay vì ép quay
                if not backed_up and left_dist < 0.25 and right_dist < 0.25 and rear_dist <= 0.30:
                    stuck_reason = (
                        f"Robot bị vật cản vây kín cả 4 phía "
                        f"(trước {front_obstacle_dist * 100:.0f}cm, sau {rear_dist * 100:.0f}cm, "
                        f"trái {left_dist * 100:.0f}cm, phải {right_dist * 100:.0f}cm)."
                    )
                    logger.error("🚨 %s — DỪNG VÀ BÁO ADMIN!", stuck_reason)
                    self.send_motor_command("stop", force=True)
                    self.status = "STUCK"
                    self.is_navigating = False
                    self.active_goal = None
                    self.nav_path = []
                    self.avoidance_locked_dir = None
                    self._notify_stuck(stuck_reason, source="pi5_nav")
                    break

                if not self.avoidance_locked_dir or (
                    (self.avoidance_locked_dir == "left" and left_dist < 0.25 and right_dist >= 0.25)
                    or (self.avoidance_locked_dir == "right" and right_dist < 0.25 and left_dist >= 0.25)
                ):
                    self.avoidance_locked_dir = "left" if left_dist >= right_dist else "right"

                turn_cmd = self.avoidance_locked_dir
                # Xoay dứt khoát 0.35s để robot thực sự xoay sang hướng thoáng (~30-35 độ)
                if not self._auto_drive(turn_cmd, force=True, speed=32):
                    return
                if self._job_cancel.wait(0.35):
                    return
                self.send_motor_command("stop", force=True)
                if self._job_cancel.wait(0.10):
                    return
                self._nav_replan = True
                continue
            else:
                if front_obstacle_dist > 0.50:
                    self.avoidance_locked_dir = None

            # Vùng giới hạn tốc độ: giảm PWM khi robot đang ở trong vùng
            in_speed_zone = any(
                z["type"] in ("SPEED_ZONE", "SLOW_SPEED") and point_in_zone(self.robot_x, self.robot_y, z)
                for z in self.nav_zones
            )

            # 3. Approach Lock (chỉ ở chặng cuối, < 40cm) để triệt tiêu xoay lắc tại đích
            if is_final and dist_to_goal < 0.40:
                if not self._auto_drive("forward", speed=22):
                    return
                speed_mps = 0.09
                self.linear_velocity = speed_mps
                self.angular_velocity = 0.0
                if self._job_cancel.wait(dt):
                    return
                continue

            # 4. Tính góc mục tiêu theo chuẩn Cartesian (+X Tiến, +Y Trái, CCW)
            desired_yaw = (math.degrees(math.atan2(dy, dx)) + 360.0) % 360.0
            yaw_error = (desired_yaw - self.robot_yaw + 540.0) % 360.0 - 180.0

            # 5. Điều khiển bám chặng hiện tại kèm Deadband 15°
            if abs(yaw_error) > 15.0:
                turn_cmd = "left" if yaw_error > 0 else "right"
                if not self._auto_drive(turn_cmd, speed=30):
                    return
                if self._job_cancel.wait(0.18):
                    return
                self.send_motor_command("stop")

                self.angular_velocity = 0.0
                self.linear_velocity = 0.0
                if self._job_cancel.wait(0.06):
                    return
            else:
                # Góc hướng đã chuẩn trong deadband: Tiến thẳng ổn định
                nav_pwm = getattr(self, "nav_speed_pwm", 28)
                if in_speed_zone:
                    nav_pwm = min(nav_pwm, 22)
                if not self._auto_drive("forward", speed=nav_pwm):
                    return
                speed_mps = getattr(self, "nav_linear_mps", 0.12)
                self.linear_velocity = speed_mps
                self.angular_velocity = 0.0
                if self._job_cancel.wait(dt):
                    return

        self.send_motor_command("stop")
        self.avoidance_locked_dir = None

    def scan_room_360(self, blocking: bool = False):
        """
        Quét 360° toàn cảnh ổn định (Stationary Multi-sweep):
        RPLiDAR A1 tự quay 360° với tần số 5.5 Hz. Robot giữ trạng thái tĩnh tuyệt đối
        để lấy toàn bộ các tia quét không gian phòng sắc nét, triệt tiêu sụt áp motor và motion distortion.
        """
        def _scan_worker():
            self._brake()
            if not self._job_cancel.wait(1.5):
                self.status = "IDLE"

        if not self._start_job(_scan_worker, "SCANNING_360"):
            return False
        if blocking:
            self._motion_thread.join()
        return True

    # =========================================================================
    # FRONTIER EXPLORATION ENGINE
    # =========================================================================

    def start_exploration(self, auto_save: bool = True, save_name: str = "auto_explored_map"):
        """Bắt đầu chế độ tự động khám phá bản đồ (Greedy Frontier Exploration)."""
        def _worker():
            self.explored_frontiers = []
            self._exploration_loop(auto_save=auto_save, save_name=save_name)

        return self._has_live_odometry() and self._start_job(_worker, "EXPLORING")

    def stop_exploration(self):
        if self.is_exploring:
            self.cancel_motion()
        return self._brake()

    def _find_frontier(self) -> Optional[tuple]:
        """
        Tìm ô frontier gần nhất: ô chưa rõ (-1) tiếp giáp với ô đã biết (0/100).
        Trả về (world_x, world_y) của frontier đó, hoặc None nếu không còn.
        """
        with self._lock:
            w = self.grid_width
            h = self.grid_height
            data = self.grid_data
            rx = self.robot_x
            ry = self.robot_y

        best_frontier = None
        best_score = float('inf')  # Ưu tiên frontier gần nhất

        # Robot vị trí trong grid
        robot_gx = int((rx - self.origin_x) / self.resolution)
        robot_gy = int((ry - self.origin_y) / self.resolution)

        for gy in range(1, h - 1):
            for gx in range(1, w - 1):
                idx = gy * w + gx
                if data[idx] != -1:   # Chỉ xét ô chưa biết
                    continue

                # Kiểm tra xem có ít nhất 1 ô lân cận đã biết không
                has_known_neighbor = False
                for dgx, dgy in [(-1, 0), (1, 0), (0, -1), (0, 1)]:
                    nidx = (gy + dgy) * w + (gx + dgx)
                    if 0 <= nidx < len(data) and data[nidx] == 0:
                        has_known_neighbor = True
                        break

                if not has_known_neighbor:
                    continue

                # Bo qua frontier da tham hoac qua gan diem da tham (< 30cm)
                world_x = self.origin_x + (gx + 0.5) * self.resolution
                world_y = self.origin_y + (gy + 0.5) * self.resolution
                frontier_key = (round(world_x, 1), round(world_y, 1))
                if frontier_key in self.explored_frontiers:
                    continue

                is_visited = False
                for ef in self.explored_frontiers:
                    if math.hypot(world_x - ef[0], world_y - ef[1]) < 0.30:
                        is_visited = True
                        break
                if is_visited:
                    continue

                dist = math.hypot(gx - robot_gx, gy - robot_gy)
                if dist < best_score:
                    best_score = dist
                    best_frontier = (world_x, world_y)

        return best_frontier

    def _plan_frontier_route(self, fx: float, fy: float) -> Optional[List[tuple]]:
        """Lap duong A* tu robot toi frontier tren map dang quet (chi di qua o da biet la trong).

        Tuong duoc noi rong theo ban kinh robot, o chua biet bi chan, vung KEEP_OUT bi chan.
        Tra ve danh sach diem trung gian, hoac None neu khong lap duoc duong.
        """
        with self._lock:
            grid = list(self.grid_data)
            w, h, res = self.grid_width, self.grid_height, self.resolution
            ox, oy = self.origin_x, self.origin_y
            start = (self.robot_x, self.robot_y)
            keepout = zones_of_type(self.nav_zones, "KEEP_OUT")
        try:
            pg = PlanGrid(grid, w, h, res, ox, oy, keepout_zones=keepout)
            path, message = plan_path(pg, start, (fx, fy))
        except Exception as exc:  # planner loi khong duoc lam dung kham pha
            logger.warning(f"⚠️ Lập đường tới frontier lỗi: {exc}")
            return None
        if path is None:
            logger.info(f"🧭 Không lập được đường A* tới frontier ({fx:.2f}, {fy:.2f}): {message}")
        return path

    def _drive_to_frontier(self, fx: float, fy: float) -> bool:
        """Di toi frontier theo duong A* (vong qua tuong); khong co duong thi chay thang + ne phan xa."""
        route = self._plan_frontier_route(fx, fy)
        if not route:
            return self._navigate_to_sync(fx, fy, timeout=25.0, goal_radius=0.30)

        logger.info(f"🧭 Đường A* tới frontier: {len(route)} chặng")
        for i, (wx, wy) in enumerate(route):
            is_last = i == len(route) - 1
            ok = self._navigate_to_sync(
                wx, wy,
                timeout=25.0,
                goal_radius=0.30 if is_last else 0.15,
            )
            if not ok:
                return False
        return True

    def _navigate_to_sync(self, target_x: float, target_y: float,
                          timeout: float = 30.0, goal_radius: float = 0.25, *, workflow=False) -> bool:
        """
        Navigate đến điểm (target_x, target_y) theo kiểu synchronous (chặn thread cho đến khi đến nơi
        hoặc timeout). Trả về True nếu đến được, False nếu thất bại/timeout.
        """
        deadline = time.monotonic() + timeout
        rate_hz = 10
        dt = 1.0 / rate_hz
        stuck_counter = 0
        last_pos = (self.robot_x, self.robot_y)
        stuck_check_interval = 20  # Kiểm tra stuck mỗi 2 giây

        while time.monotonic() < deadline:
            active = self.is_workflow_running if workflow else self.is_exploring
            if not active or not self._auto_ready():
                self.avoidance_locked_dir = None
                return False

            dx = target_x - self.robot_x
            dy = target_y - self.robot_y
            dist = math.hypot(dx, dy)

            # 1. Đã đến đích (Goal Reached)
            if dist < goal_radius:
                self.avoidance_locked_dir = None
                return self._brake()

            # 2. Kiểm tra kẹt (Robot Stuck Detection)
            stuck_counter += 1
            if stuck_counter >= stuck_check_interval:
                moved = math.hypot(self.robot_x - last_pos[0], self.robot_y - last_pos[1])
                if moved < 0.03:  # Di chuyển < 3cm trong 2 giây = stuck
                    logger.warning("⚠️ Robot bị kẹt — bỏ qua frontier này.")
                    self.send_motor_command("stop")
                    self.avoidance_locked_dir = None
                    return False
                last_pos = (self.robot_x, self.robot_y)
                stuck_counter = 0

            # 3. Né vật cản an toàn: Lùi nhẹ nếu quá gần + Xoay dứt khoát (triệt tiêu rung giật 80ms)
            front_dist = self.get_front_distance()
            if front_dist < 0.40:
                logger.warning(f"⚠️ Frontier navigation: Vật cản phía trước cách {front_dist:.2f}m! Rẽ tránh an toàn...")
                self.send_motor_command("stop", force=True)

                # Nếu khoảng cách quá sát (< 30cm): Lùi nhẹ 0.25s để tạo khoảng hở an toàn quay đầu
                if front_dist < 0.30:
                    rear_dist = self.get_rear_distance()
                    if rear_dist > 0.35:
                        if not self._auto_drive("backward", force=True, speed=35):
                            return False
                        if self._job_cancel.wait(0.25):
                            return False
                        self.send_motor_command("stop", force=True)
                        if self._job_cancel.wait(0.08):
                            return False

                if not self.avoidance_locked_dir:
                    left_dist = self.get_left_distance()
                    right_dist = self.get_right_distance()
                    self.avoidance_locked_dir = "left" if left_dist >= right_dist else "right"

                turn_cmd = self.avoidance_locked_dir
                # Xoay dứt khoát 0.35s ở công suất 38% để xe thực sự quay được góc ~30-35 độ
                if not self._auto_drive(turn_cmd, force=True, speed=32):
                    return False
                if self._job_cancel.wait(0.35):
                    return False
                self.send_motor_command("stop", force=True)
                if self._job_cancel.wait(0.10):
                    return False
                continue
            else:
                if front_dist > 0.50:
                    self.avoidance_locked_dir = None

            # 4. Approach Lock (Khóa góc khi cự ly gần < 40cm để triệt tiêu hiện tượng lắc quay vòng quanh đích)
            if dist < 0.40:
                if not self._auto_drive("forward", speed=30):
                    return False
                speed_mps = 0.14
                self.linear_velocity = speed_mps
                self.angular_velocity = 0.0
                if self._job_cancel.wait(dt):
                    return False
                continue

            # 5. Tính góc mục tiêu theo chuẩn Cartesian (+X Tiến, +Y Trái, CCW)
            desired_yaw = (math.degrees(math.atan2(dy, dx)) + 360.0) % 360.0
            yaw_error = (desired_yaw - self.robot_yaw + 540.0) % 360.0 - 180.0

            # 6. Điều khiển bám mục tiêu kèm Deadband 15°
            if abs(yaw_error) > 15.0:
                turn_cmd = "left" if yaw_error > 0 else "right"
                if not self._auto_drive(turn_cmd, speed=30):
                    return False
                if self._job_cancel.wait(0.18):
                    return False
                self.send_motor_command("stop")
                self.angular_velocity = 0.0
                self.linear_velocity = 0.0
                if self._job_cancel.wait(0.06):
                    return False
            else:
                # Góc hướng đã chuẩn trong deadband: Tiến thẳng ổn định
                nav_pwm = getattr(self, "nav_speed_pwm", 28)
                if not self._auto_drive("forward", speed=nav_pwm):
                    return False
                speed_mps = getattr(self, "nav_linear_mps", 0.12)
                self.linear_velocity = speed_mps
                self.angular_velocity = 0.0
                if self._job_cancel.wait(dt):
                    return False

        self.send_motor_command("stop")
        self.avoidance_locked_dir = None
        return False

    def _exploration_loop(self, auto_save: bool = True, save_name: str = "auto_explored_map"):
        """Vòng lặp khám phá: tìm frontier → di chuyển → quét → lặp cho đến khi hết frontier."""
        # 1. Thu thập dữ liệu quét 360° tại chỗ xuất phát (Stationary Multi-sweep)
        logger.info("📡 Thu thập dữ liệu quét 360° toàn cảnh tại vị trí xuất phát (Stationary Multi-sweep)...")
        self.send_motor_command("stop", force=True)
        if self._job_cancel.wait(1.5):
            return

        if not self.is_exploring:
            self.send_motor_command("stop", force=True)
            self.status = "IDLE"
            return

        self.status = "EXPLORING"

        # 2. Đảm bảo LiDAR đã có dữ liệu quét thực tế trước khi tìm frontier
        wait_start = time.time()
        while len(self.get_latest_scans()) == 0 and time.time() - wait_start < 5.0 and self.is_exploring:
            logger.warning("⏳ Đang chờ RPLiDAR gửi tia quét...")
            if self._job_cancel.wait(0.5):
                return

        if len(self.get_latest_scans()) == 0:
            logger.error("❌ RPLiDAR chưa gửi tia quét nào. Thử kích hoạt tái kết nối khẩn cấp...")
            self.connect(force=True)
            if self._job_cancel.wait(1.0):
                return

        max_frontiers = 200  # Giới hạn số frontier để tránh chạy vô tận
        frontier_count = 0
        consecutive_stuck_frontiers = 0

        while self.is_exploring and frontier_count < max_frontiers:
            if not self._auto_ready():
                return
            frontier = self._find_frontier()

            if frontier is None:
                # Kiểm tra nếu bản đồ hoàn toàn chưa có điểm nào (chưa có free cell do tia laser bị cản)
                with self._lock:
                    known_free = sum(1 for v in self.grid_data if v == 0)
                if known_free < 20 and frontier_count == 0:
                    logger.warning(f"⚠️ Bản đồ mới có {known_free} ô trống, nhích nhẹ 0.3m để mở rộng góc quan sát...")
                    frontier_count += 1  # Only one probe if the map stays empty.
                    if not self._auto_drive("forward", speed=35):
                        return
                    if self._job_cancel.wait(0.6):
                        return
                    self.send_motor_command("stop")
                    if self._job_cancel.wait(0.8):
                        return
                    continue

                logger.info("🎉 KHÁM PHÁ HOÀN THÀNH — Đã quét toàn bộ khu vực!")
                break

            fx, fy = frontier
            frontier_count += 1
            logger.info(f"🧭 [{frontier_count}] Di chuyển tới frontier ({fx:.2f}, {fy:.2f})...")

            success = self._drive_to_frontier(fx, fy)
            if self._job_cancel.is_set() or self.status in ("SENSOR_UNAVAILABLE", "MOTION_FAILED"):
                return
            frontier_key = (round(fx, 1), round(fy, 1))
            self.explored_frontiers.append(frontier_key)

            if success:
                consecutive_stuck_frontiers = 0
                # Đã tới frontier: Dừng yên 0.8s để RPLiDAR A1 quét ổn định toàn cảnh không gian mới
                self.send_motor_command("stop")
                if self._job_cancel.wait(0.8):
                    return
            else:
                consecutive_stuck_frontiers += 1
                logger.warning(f"⚠️ Không đến được frontier ({fx:.2f}, {fy:.2f}) — tiếp tục điểm kế tiếp.")
                if consecutive_stuck_frontiers >= 3:
                    stuck_reason = (
                        f"Robot bị kẹt liên tiếp {consecutive_stuck_frontiers} điểm frontier khi tự quét bản đồ."
                    )
                    logger.error("🚨 %s — TẠM DỪNG KHÁM PHÁ VÀ BÁO ADMIN!", stuck_reason)
                    self._notify_stuck(stuck_reason, source="pi5_explore")
                    self.send_motor_command("stop", force=True)
                    self.status = "STUCK"
                    self.is_exploring = False
                    break

        # Kết thúc khám phá
        self.send_motor_command("stop")
        if self.status != "STUCK":
            self.status = "IDLE"
        self.is_exploring = False
        logger.info(f"🗺️ Khám phá hoàn tất — đã thăm {frontier_count} frontier.")

        if auto_save:
            try:
                result = self.save_map(save_name)
            except SavedNameConflict as exc:
                logger.warning("%s", exc)
            else:
                logger.info("💾 Tự động lưu bản đồ: %s", result)

    # =========================================================================
    # STATIC OVERLAY MAP
    # =========================================================================

    def load_overlay_map(self, overlay_path: str) -> bool:
        """
        Nạp floor plan JSON cứng (bản đồ overlay).
        Format:
        {
          "width": 800, "height": 800,
          "resolution": 0.025, "origin_x": -10.0, "origin_y": -10.0,
          "walls": [[gx, gy], ...],          # Ô tường cứng
          "waypoints": [{"name": "Lobby", "x": 1.2, "y": 0.5}, ...],
          "zones": [{"name": "Reception", "type": "poi", "x": 0.5, "y": 1.0, "radius": 0.5}],
          "no_go_zones": [[gx, gy], ...]     # Vùng cấm robot
        }
        """
        try:
            with open(overlay_path, "r", encoding="utf-8") as f:
                data = json.load(f)

            w = data.get("width", self.grid_width)
            h = data.get("height", self.grid_height)

            overlay = [-1] * (w * h)

            # Vẽ tường cứng
            for gx, gy in data.get("walls", []):
                if 0 <= gx < w and 0 <= gy < h:
                    overlay[gy * w + gx] = 100

            # Vùng no-go cũng là tường cứng
            for gx, gy in data.get("no_go_zones", []):
                if 0 <= gx < w and 0 <= gy < h:
                    overlay[gy * w + gx] = 100

            with self._lock:
                self._overlay_grid = overlay
                self._overlay_waypoints = data.get("waypoints", [])
                self._overlay_zones = data.get("zones", [])
                self._overlay_active = True

            logger.info(f"🏢 Đã nạp overlay map: {len(data.get('walls', []))} tường, "
                        f"{len(self._overlay_waypoints)} waypoints.")
            return True
        except Exception as e:
            logger.error(f"❌ Lỗi nạp overlay map: {e}")
            return False

    def merge_maps(self) -> List[int]:
        """
        Hợp nhất LiDAR map + Overlay map:
        - Overlay tường cứng ghi đè lên LiDAR map (tường cứng luôn thắng)
        - Vùng trống trong overlay KHÔNG xóa vật cản LiDAR (thực tế thắng)
        """
        with self._lock:
            lidar = list(self.grid_data)
            overlay = list(self._overlay_grid)

        if not overlay or len(overlay) != len(lidar):
            return lidar

        merged = []
        for i, lval in enumerate(lidar):
            oval = overlay[i]
            if oval == 100:        # Tường cứng luôn thắng
                merged.append(100)
            else:
                merged.append(lval)
        return merged

    def save_overlay_template(self, name: str = "floor_plan") -> str:
        """Tạo file JSON template overlay map rỗng để user chỉnh sửa."""
        template = {
            "name": name,
            "description": "Static floor plan overlay cho HC-Robot",
            "width": self.grid_width,
            "height": self.grid_height,
            "resolution": self.resolution,
            "origin_x": self.origin_x,
            "origin_y": self.origin_y,
            "walls": [],
            "no_go_zones": [],
            "waypoints": [
                {"name": "Diem_Xuat_Phat", "x": 0.0, "y": 0.0, "description": "Vị trí gốc/dock"},
                {"name": "Vi_Tri_A",      "x": 1.0, "y": 0.0, "description": "Điền tọa độ thực"},
            ],
            "zones": [
                {"name": "Reception", "type": "poi", "x": 0.5, "y": 1.0, "radius": 0.5},
            ],
        }
        path = os.path.join(MAPS_DIR, f"{name}_overlay.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(template, f, indent=2, ensure_ascii=False)
        logger.info(f"📄 Đã tạo template overlay map tại: {path}")
        return path

    # =========================================================================
    # WORKFLOW ENGINE
    # =========================================================================

    def list_workflows(self) -> List[Dict]:
        """Lấy danh sách tất cả workflow đã lưu."""
        workflows = []
        for fname in sorted(os.listdir(WORKFLOWS_DIR)):
            if fname.endswith(".json"):
                fpath = os.path.join(WORKFLOWS_DIR, fname)
                try:
                    with open(fpath, "r", encoding="utf-8") as f:
                        data = json.load(f)
                    workflows.append({
                        "id": data.get("id", fname.replace(".json", "")),
                        "name": data.get("name", ""),
                        "description": data.get("description", ""),
                        "created_at": data.get("created_at", ""),
                        "step_count": len(data.get("steps", [])),
                    })
                except Exception:
                    pass
        return workflows

    def save_workflow(self, workflow: Dict) -> str:
        """Lưu workflow ra file JSON."""
        wid = workflow.get("id") or f"wf_{uuid4().hex}"
        name = workflow.get("name") or ""
        name_key = normalize("NFC", name.strip()).casefold()
        workflow["id"] = wid
        workflow["created_at"] = workflow.get("created_at") or time.strftime("%Y-%m-%d %H:%M:%S")
        path = os.path.join(WORKFLOWS_DIR, f"{wid}.json")
        with self._lock:
            matches = {
                saved["id"] for saved in self.list_workflows()
                if normalize("NFC", saved["name"].strip()).casefold() == name_key
            }
            if matches and wid not in matches:
                raise SavedNameConflict(f"Tên workflow '{name.strip()}' đã tồn tại. Hãy chọn tên khác.")
            with open(path, "w", encoding="utf-8") as f:
                json.dump(workflow, f, indent=2, ensure_ascii=False)
        logger.info(f"💾 Đã lưu workflow '{workflow.get('name', wid)}'")
        return wid

    def delete_workflow(self, wid: str) -> bool:
        """Xóa workflow."""
        path = os.path.join(WORKFLOWS_DIR, f"{wid}.json")
        if os.path.exists(path):
            os.remove(path)
            return True
        return False

    def execute_workflow(self, wid: str) -> bool:
        """Thực thi workflow theo ID trong background thread."""
        epoch = self._job_epoch
        path = os.path.join(WORKFLOWS_DIR, f"{wid}.json")
        if not os.path.exists(path):
            logger.error(f"❌ Không tìm thấy workflow '{wid}'")
            return False

        with open(path, "r", encoding="utf-8") as f:
            wf = json.load(f)

        with self._job_lock:
            if (self.emergency_stopped or epoch != self._job_epoch
                    or (self._motion_thread and self._motion_thread.is_alive())):
                return False
            self.active_workflow = wf
            self.workflow_step_index = 0
            self.workflow_progress = {
                "id": wid, "name": wf.get("name", ""),
                "total_steps": len(wf.get("steps", [])),
                "current_step": 0, "status": "RUNNING",
            }
            return self._start_job(self._workflow_loop, "WORKFLOW_RUNNING")

    def stop_workflow(self):
        if self.is_workflow_running:
            self.cancel_motion()
        return self._brake()

    def _workflow_loop(self):
        steps = (self.active_workflow or {}).get("steps", [])
        for i, step in enumerate(steps):
            if self._job_cancel.is_set() or not self.is_workflow_running:
                return
            self.workflow_step_index = i
            self.workflow_progress["current_step"] = i + 1
            action = step.get("action", "navigate")
            if action == "navigate":
                success = self._navigate_to_sync(
                    float(step["x"]), float(step["y"]), timeout=float(step.get("timeout", 45.0)),
                    workflow=True)
            elif action == "return_home":
                success = self._navigate_to_sync(0.0, 0.0, timeout=60.0, workflow=True)
            elif action in ("wait", "scan_360"):
                duration = 1.5 if action == "scan_360" else float(step.get("wait_sec", 2.0))
                success = self._brake() and not self._job_cancel.wait(duration)
                if action == "scan_360":
                    success = success and self._has_live_scan()
            else:
                success = False
            if not success:
                with self._job_lock:
                    if not self._job_cancel.is_set():
                        self.workflow_progress["status"] = "FAILED"
                        if self.status == "WORKFLOW_RUNNING":
                            self.status = "WORKFLOW_FAILED"
                return
        with self._job_lock:
            if not self._job_cancel.is_set():
                self.workflow_progress["status"] = "COMPLETED"
                self.is_workflow_running = False
                self.status = "IDLE"


# Khởi tạo singleton Core
slam_core = RPLidarSLAMCore()
pi_power_monitor = PiPowerMonitor()
pi_battery_estimator = PiBatteryEstimator(
    state_path=os.path.join(ROBOT_DIR, "config", "pi_battery_session.json"),
    minutes_per_percent=float(os.getenv("HCROBOT_PI_BATTERY_MIN_PER_PERCENT", "5.0")),
    start_percent=float(os.getenv("HCROBOT_PI_BATTERY_START_PERCENT", "100")),
)

# Khởi tạo FastAPI Server cho Web Admin (hoặc DummyApp nếu chạy test offline)
if HAS_FASTAPI:
    app = FastAPI(title="HC-Robot Pi5 LiDAR SLAM & Navigation Service")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
else:
    class DummyApp:
        def get(self, *args, **kwargs): return lambda f: f
        def post(self, *args, **kwargs): return lambda f: f
        def put(self, *args, **kwargs): return lambda f: f
        def delete(self, *args, **kwargs): return lambda f: f
        def websocket(self, *args, **kwargs): return lambda f: f
    app = DummyApp()


class NavigateGoalRequest(BaseModel):
    target_x: float
    target_y: float
    target_yaw: Optional[float] = None
    speed: Optional[int] = 25
    linear_speed: Optional[float] = 0.12


class SetPoseRequest(BaseModel):
    x: float
    y: float
    yaw: float = 0.0  # độ (degree), cùng đơn vị với robot_pose trong telemetry
    refine: bool = True  # khớp LiDAR với bản đồ để tinh chỉnh pose đặt tay


class ExploreStartRequest(BaseModel):
    auto_save: bool = True
    save_name: str = "auto_explored_map"


class WorkflowStep(BaseModel):
    name: str
    action: str  # navigate | wait | scan_360 | return_home
    x: Optional[float] = None
    y: Optional[float] = None
    wait_sec: Optional[float] = 2.0
    timeout: Optional[float] = 45.0
    speed: Optional[int] = 45


class WorkflowCreateRequest(BaseModel):
    id: Optional[str] = None
    name: str
    description: Optional[str] = ""
    steps: List[WorkflowStep]


class OverlayLoadRequest(BaseModel):
    map_name: str  # Tên file overlay (trong MAPS_DIR): ví dụ "floor_plan_overlay"


class BatterySyncRequest(BaseModel):
    percent: Optional[float] = None  # % đang hiện trên cục pin dự phòng
    minutes_per_percent: Optional[float] = None  # đặt tay tốc độ tụt


@app.get("/api/v1/map/current")
async def get_current_map():
    map_data = slam_core.get_grid_map()
    return {
        "status": "SUCCESS",
        "width": map_data["width"],
        "height": map_data["height"],
        "resolution": map_data["resolution"],
        "origin_x": map_data["origin_x"],
        "origin_y": map_data["origin_y"],
        "grid_data": map_data["grid_data"],
        "waypoints": [],
        "zones": [],
    }


@app.get("/api/v1/map/lidar_status")
async def get_lidar_status():
    scan_age = None if slam_core.last_scan_time <= 0 else max(0.0, time.time() - slam_core.last_scan_time)
    data_live = bool(scan_age is not None and scan_age < 1.5 and slam_core.last_scan_points > 0)
    return {
        "status": "LIVE" if data_live else ("NO_SCAN" if slam_core.is_connected else "OFFLINE"),
        "is_connected": slam_core.is_connected,
        "is_running": slam_core.is_running,
        "data_live": data_live,
        "scan_points": slam_core.last_scan_points,
        "last_scan_age_sec": None if scan_age is None else round(scan_age, 2),
        "device_info": slam_core.device_info,
        "last_error": slam_core.last_error,
    }


@app.post("/api/v1/map/connect_lidar")
async def connect_lidar():
    success = slam_core.connect(force=True)
    if success:
        slam_core.start_scanning()
        # Serial open/GET_HEALTH is not enough. Wait for a complete 360-degree
        # scan so callers cannot mistake an open port for live sensor data.
        for _ in range(25):
            if slam_core.last_scan_time > 0 and time.time() - slam_core.last_scan_time < 1.0:
                return {
                    "status": "SUCCESS",
                    "message": "RPLiDAR đang phát dữ liệu scan thật",
                    "scan_points": slam_core.last_scan_points,
                    "info": slam_core.device_info,
                }
            await asyncio.sleep(0.2)
        return {
            "status": "FAILED",
            "message": slam_core.last_error or "Đã mở cổng LiDAR nhưng không nhận được dữ liệu scan.",
            "info": slam_core.device_info,
        }
    return {"status": "FAILED", "message": slam_core.last_error or "Không thể kết nối RPLiDAR"}


@app.get("/api/v1/system/power")
def get_pi_power():
    """Nguồn cấp Pi 5 đọc từ PMIC. Hàm sync để FastAPI chạy vcgencmd trong threadpool."""
    return {
        "status": "SUCCESS",
        "power": pi_power_monitor.get(),
        "battery": pi_battery_estimator.snapshot(),
    }


def _read_pi_wifi_status() -> Dict[str, Any]:
    """Đọc tình trạng kết nối, tên SSID và tốc độ liên kết Wi-Fi của Raspberry Pi 5."""
    import re
    import subprocess

    adapter = wifi_adapter_status()
    iface = adapter["interface"]
    if not iface:
        return {"connected": False, "interface": None, "status": "OFFLINE", "adapter": adapter}

    operstate = ""
    try:
        with open(f"/sys/class/net/{iface}/operstate", "r", encoding="utf-8") as f:
            operstate = f.read().strip().lower()
    except OSError:
        pass

    ssid: Optional[str] = None
    bssid: Optional[str] = None
    tx_mbps: Optional[float] = None
    rx_mbps: Optional[float] = None
    signal_dbm: Optional[int] = None
    signal_percent: Optional[int] = None
    band: Optional[str] = None
    connected = False

    # 1. Ưu tiên `iw dev <iface> link` (chuẩn trên Raspberry Pi OS)
    try:
        proc = subprocess.run(
            ["iw", "dev", iface, "link"],
            capture_output=True,
            text=True,
            timeout=1.2,
            check=False,
        )
        out = proc.stdout or ""
        if proc.returncode == 0 and out and "Not connected" not in out:
            ap = re.search(r"Connected to ((?:[0-9a-f]{2}:){5}[0-9a-f]{2})\b", out, re.IGNORECASE)
            if ap:
                bssid = ap.group(1).lower()
            m_ssid = re.search(r"^\s*SSID:\s*(.+?)\s*$", out, re.MULTILINE)
            if m_ssid:
                ssid = m_ssid.group(1).strip()
                connected = True
            m_tx = re.search(r"tx bitrate:\s*([0-9]+(?:\.[0-9]+)?)\s*MBit/s", out, re.IGNORECASE)
            if m_tx:
                tx_mbps = round(float(m_tx.group(1)), 1)
            m_rx = re.search(r"rx bitrate:\s*([0-9]+(?:\.[0-9]+)?)\s*MBit/s", out, re.IGNORECASE)
            if m_rx:
                rx_mbps = round(float(m_rx.group(1)), 1)
            m_sig = re.search(r"signal:\s*(-?[0-9]+)\s*dBm", out, re.IGNORECASE)
            if m_sig:
                signal_dbm = int(m_sig.group(1))
            m_freq = re.search(r"freq:\s*([0-9]+)", out, re.IGNORECASE)
            if m_freq:
                freq_mhz = int(m_freq.group(1))
                band = "5 GHz" if freq_mhz >= 4900 else ("2.4 GHz" if freq_mhz >= 2400 else None)
    except Exception:
        pass

    # 2. Fallback nmcli (Raspberry Pi OS Bookworm dùng NetworkManager)
    if not ssid or tx_mbps is None:
        try:
            proc = subprocess.run(
                ["nmcli", "-t", "-f", "ACTIVE,SSID,SIGNAL,RATE,BSSID,FREQ", "dev", "wifi", "list",
                 "ifname", iface, "--rescan", "no"],
                env={**os.environ, "LC_ALL": "C"},
                capture_output=True,
                text=True,
                timeout=1.5,
                check=False,
            )
            if proc.returncode == 0:
                for line in (proc.stdout or "").splitlines():
                    if not line.startswith("yes:"):
                        continue
                    parts = split_terse(line)
                    if len(parts) >= 4:
                        connected = True
                        if not ssid and parts[1]:
                            ssid = parts[1].strip()
                        if not bssid and len(parts) > 4 and re.fullmatch(r"(?:[0-9a-f]{2}:){5}[0-9a-f]{2}", parts[4], re.I):
                            bssid = parts[4].lower()
                        if signal_percent is None and parts[2].isdigit():
                            signal_percent = int(parts[2])
                        if not band and len(parts) > 5 and (freq := re.match(r"(\d+)", parts[5])):
                            band = "5 GHz" if int(freq[1]) >= 4900 else "2.4 GHz"
                        if tx_mbps is None:
                            m_rate = re.search(r"([0-9]+(?:\.[0-9]+)?)", parts[3])
                            if m_rate:
                                tx_mbps = round(float(m_rate.group(1)), 1)
                        break
        except Exception:
            pass

    # 3. Fallback iwgetid nếu vẫn thiếu SSID
    if not ssid:
        try:
            proc = subprocess.run(
                ["iwgetid", iface, "-r"],
                capture_output=True,
                text=True,
                timeout=1.0,
                check=False,
            )
            val = (proc.stdout or "").strip()
            if proc.returncode == 0 and val:
                ssid = val
                connected = True
        except Exception:
            pass

    if not connected and operstate == "up" and ssid:
        connected = True

    if signal_percent is None and signal_dbm is not None:
        signal_percent = max(0, min(100, 2 * (signal_dbm + 100)))

    link_speed_mbps = tx_mbps if tx_mbps is not None else rx_mbps
    weak = (
        connected
        and (
            (signal_dbm is not None and signal_dbm <= -78)
            or (signal_percent is not None and signal_percent < 35)
            or (link_speed_mbps is not None and link_speed_mbps < 20.0)
        )
    )

    return {
        "status": "WEAK" if weak else ("LIVE" if connected else "OFFLINE"),
        "connected": connected,
        "interface": iface,
        "adapter": adapter,
        "ssid": ssid,
        "bssid": bssid,
        "tx_mbps": tx_mbps,
        "rx_mbps": rx_mbps,
        "link_speed_mbps": link_speed_mbps,
        "signal_dbm": signal_dbm,
        "signal_percent": signal_percent,
        "band": band,
    }


network_status = NetworkStatus()
wifi_heatmap = WifiHeatmap()
bandwidth_limited = BandwidthLimit()


@app.get("/api/v1/system/roaming_ready")
async def roaming_ready():
    """Only report idle if the integrated motor and safety controller both agree."""
    bridge = getattr(slam_core, "mqtt_bridge", None)
    ready = (getattr(slam_core.pi_motor, "motion", None) == "stop"
             and getattr(slam_core.safety, "motion", None) == "stop"
             and getattr(bridge, "_owner", "unknown") is None
             and time.monotonic() - getattr(bridge, "_last_intent", float("-inf")) >= 5
             and not (slam_core.is_exploring or slam_core.is_navigating or slam_core.is_workflow_running)
             and not (slam_core._motion_thread and slam_core._motion_thread.is_alive()))
    return {"ready": bool(ready), "mqtt": getattr(bridge, "connected", None)}


@app.get("/api/v1/system/network_status")
def get_pi_network_status():
    status = network_status.snapshot(_read_pi_wifi_status)
    bridge = getattr(slam_core, "mqtt_bridge", None)
    if bridge and not status["switching"]:
        return {**status, "pi_mqtt": getattr(bridge, "connected", None)}
    return status


@app.get("/api/v1/system/wifi_heatmap")
def get_wifi_heatmap(map_id: str, version: Optional[str] = None, ssid: Optional[str] = None):
    robot = getattr(getattr(slam_core, "mqtt_bridge", None), "robot_id", None)
    return wifi_heatmap.survey(robot, map_id, version, ssid)


@app.get("/api/v1/system/hardware_status")
def get_pi_hardware_status(include_wifi: bool = True):
    """Tổng hợp tình trạng & tốc độ kết nối của tất cả phần cứng trên Raspberry Pi 5."""
    now = time.time()
    scan_age = None if slam_core.last_scan_time <= 0 else max(0.0, now - slam_core.last_scan_time)
    lidar_live = scan_age is not None and scan_age < 1.5 and slam_core.last_scan_points > 0
    lidar_hz = round(slam_core.scan_hz, 1) if lidar_live and slam_core.scan_hz > 0 else 0.0

    # ESP32 Serial Hub (Sonar + IMU + Encoder)
    esp_reader = getattr(slam_core, "esp32_reader", None)
    esp_connected = bool(esp_reader is not None and getattr(esp_reader, "connected", False))
    esp_snapshot = None
    if esp_reader is not None:
        try:
            esp_snapshot = esp_reader.latest()
        except Exception:
            esp_snapshot = None
    esp_age = None
    if esp_snapshot is not None:
        try:
            esp_age = round(max(0.0, esp_snapshot.age_seconds()), 2)
        except Exception:
            esp_age = None
    esp_live = bool(esp_snapshot is not None and esp_age is not None and esp_age < 1.5)
    esp_hz = getattr(esp_reader, "packet_hz", 0.0) if (esp_reader is not None and esp_live) else 0.0

    distances = esp_snapshot.distances if esp_snapshot is not None else {}
    sonar_active = [k for k in ("front", "rear", "left", "right") if distances.get(k) is not None]
    imu_live = bool(esp_live and esp_snapshot is not None and esp_snapshot.mpu_available)
    encoders_raw = esp_snapshot.encoders if (esp_live and esp_snapshot is not None and isinstance(esp_snapshot.encoders, dict)) else None
    encoders_live = bool(encoders_raw)

    # Motor Controller (L298N GPIO)
    motor = getattr(slam_core, "pi_motor", None)
    motor_is_mock = bool(getattr(motor, "is_mock", True)) if motor is not None else True
    motor_has_lgpio = getattr(motor, "_lgpio_handle", None) is not None if motor is not None else False
    motor_backend = "none" if motor is None else ("mock" if motor_is_mock else ("lgpio" if motor_has_lgpio else "gpiozero"))

    return {
        "status": "SUCCESS",
        "timestamp": round(now, 3),
        "wifi": _read_pi_wifi_status() if include_wifi else None,
        "power": pi_power_monitor.get(),
        "battery": pi_battery_estimator.snapshot(),
        "lidar": {
            "status": "LIVE" if lidar_live else ("NO_SCAN" if slam_core.is_connected else "OFFLINE"),
            "connected": slam_core.is_connected,
            "data_live": lidar_live,
            "port": slam_core.port,
            "baudrate": getattr(slam_core, "baudrate", 115200),
            "scan_hz": lidar_hz,
            "scan_points": slam_core.last_scan_points,
            "last_scan_age_sec": None if scan_age is None else round(scan_age, 2),
            "device_info": slam_core.device_info,
            "last_error": slam_core.last_error,
        },
        "esp32": {
            "status": "LIVE" if esp_live else ("CONNECTED_NO_DATA" if esp_connected else "OFFLINE"),
            "connected": esp_connected,
            "data_live": esp_live,
            "port": esp_snapshot.port if esp_snapshot is not None else getattr(esp_reader, "configured_port", None),
            "baudrate": getattr(esp_reader, "baudrate", 115200) if esp_reader is not None else None,
            "packet_hz": esp_hz,
            "age_sec": esp_age,
            "sonar": {
                "live": esp_live and len(sonar_active) > 0,
                "active_count": len(sonar_active),
                "total_count": 4,
                "distances_cm": distances,
            },
            "imu": {
                "live": imu_live,
                "yaw_rate_dps": esp_snapshot.yaw_rate_dps if imu_live and esp_snapshot is not None else None,
            },
            "encoders": {
                "live": encoders_live,
                "channels": len(encoders_raw) if encoders_raw else 0,
            },
        },
        "motor": {
            "status": "LIVE" if (motor is not None and not motor_is_mock) else ("MOCK" if motor is not None else "OFFLINE"),
            "connected": bool(motor is not None and not motor_is_mock),
            "is_mock": motor_is_mock,
            "backend": motor_backend,
            "gpio_chip": getattr(motor, "gpio_chip_num", None) if motor is not None else None,
            "speed_percent": getattr(motor, "speed", None) if motor is not None else None,
            "motion": getattr(motor, "motion", "stop") if motor is not None else None,
        },
    }


@app.post("/api/v1/system/battery/sync")
def sync_pi_battery(req: BatterySyncRequest):
    """Nhập % trên cục pin dự phòng để đặt lại mốc ước tính (tự học tốc độ tụt)."""
    if req.percent is None and req.minutes_per_percent is None:
        return {"status": "FAILED", "message": "Cần percent hoặc minutes_per_percent"}
    try:
        battery = pi_battery_estimator.sync(req.percent, req.minutes_per_percent)
    except RuntimeError as exc:
        return {"status": "FAILED", "message": str(exc)}
    return {"status": "SUCCESS", "battery": battery}


class PiSystemConfigUpdateRequest(BaseModel):
    robot_id: Optional[str] = None
    robot_name: Optional[str] = None
    default_speed_percent: Optional[int] = None
    invert_left_direction: Optional[bool] = None
    invert_right_direction: Optional[bool] = None
    front_stop_cm: Optional[float] = None
    rear_stop_cm: Optional[float] = None
    left_stop_cm: Optional[float] = None
    right_stop_cm: Optional[float] = None
    turn_clearance_cm: Optional[float] = None
    lidar_safety: Optional[bool] = None
    mqtt_enabled: Optional[bool] = None
    mqtt_broker_host: Optional[str] = None
    mqtt_broker_port: Optional[int] = None
    sensor_interval_sec: Optional[float] = None
    hardware_interval_sec: Optional[float] = None


def _pi_settings_yaml_path() -> Path:
    robot_dir = Path(__file__).resolve().parents[1]
    primary = robot_dir / "settings.yaml"
    if primary.is_file():
        return primary
    fallback = robot_dir / "config" / "settings.yaml"
    return fallback if fallback.is_file() else primary


def _read_pi_network_macs() -> Dict[str, str]:
    macs: Dict[str, str] = {}
    net_dir = Path("/sys/class/net")
    if not net_dir.is_dir():
        return macs
    for iface_dir in sorted(net_dir.iterdir()):
        name = iface_dir.name
        if name == "lo":
            continue
        addr_file = iface_dir / "address"
        try:
            raw = addr_file.read_text(encoding="utf-8").strip().upper()
            if raw and raw != "00:00:00:00:00:00":
                macs[name] = raw
        except OSError:
            continue
    return macs


def _extract_pi_config_dict(raw_yaml: Dict[str, Any]) -> Dict[str, Any]:
    robot_cfg = raw_yaml.get("robot") if isinstance(raw_yaml.get("robot"), dict) else {}
    gpio_cfg = robot_cfg.get("gpio") if isinstance(robot_cfg.get("gpio"), dict) else {}
    safety_cfg = robot_cfg.get("safety") if isinstance(robot_cfg.get("safety"), dict) else {}
    mqtt_cfg = robot_cfg.get("mqtt") if isinstance(robot_cfg.get("mqtt"), dict) else {}
    motor = getattr(slam_core, "pi_motor", None)
    default_spd = gpio_cfg.get("default_speed_percent")
    if default_spd is None and motor is not None:
        default_spd = getattr(motor, "speed", 50)
    return {
        "robot_id": str(robot_cfg.get("id") or "hc_pi5_01"),
        "robot_name": str(robot_cfg.get("name") or "HCRobot Concierge"),
        "default_speed_percent": int(default_spd if default_spd is not None else 50),
        "invert_left_direction": bool(gpio_cfg.get("invert_left_direction", False)),
        "invert_right_direction": bool(gpio_cfg.get("invert_right_direction", True)),
        "front_stop_cm": float(safety_cfg.get("front_stop_cm", 15.0)),
        "rear_stop_cm": float(safety_cfg.get("rear_stop_cm", 12.0)),
        "left_stop_cm": float(safety_cfg.get("left_stop_cm", 15.0)),
        "right_stop_cm": float(safety_cfg.get("right_stop_cm", 15.0)),
        "turn_clearance_cm": float(safety_cfg.get("turn_clearance_cm", 6.0)),
        "lidar_safety": bool(safety_cfg.get("lidar_safety", True)),
        "mqtt_enabled": bool(mqtt_cfg.get("enabled", True)),
        "mqtt_broker_host": str(mqtt_cfg.get("broker_host") or "127.0.0.1"),
        "mqtt_broker_port": int(mqtt_cfg.get("broker_port", 1883)),
        "sensor_interval_sec": float(mqtt_cfg.get("sensor_interval_sec", 0.5)),
        "hardware_interval_sec": float(mqtt_cfg.get("hardware_interval_sec", 2.0)),
    }


def _read_pi_yaml_file(path: Path) -> Dict[str, Any]:
    if not path.is_file():
        return {}
    try:
        import yaml
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


@app.get("/api/v1/system/config")
def get_pi_system_config():
    """Đọc cấu hình thực tế trên Raspberry Pi 5 (settings.yaml + trạng thái runtime)."""
    import socket as _socket

    path = _pi_settings_yaml_path()
    raw = _read_pi_yaml_file(path)
    cfg = _extract_pi_config_dict(raw)
    motor = getattr(slam_core, "pi_motor", None)
    safety = getattr(slam_core, "safety", None)
    return {
        "status": "SUCCESS",
        "source": "pi5_http_api",
        "config_path": str(path),
        "hostname": _socket.gethostname(),
        "mac_addresses": _read_pi_network_macs(),
        "config": cfg,
        "runtime": {
            "motor_speed_percent": getattr(motor, "speed", None) if motor is not None else None,
            "safety_active": safety is not None and hasattr(safety, "thresholds_cm"),
            "safety_thresholds_cm": dict(getattr(safety, "thresholds_cm", {})) if safety is not None and hasattr(safety, "thresholds_cm") else None,
        },
        "timestamp": round(time.time(), 3),
    }


@app.put("/api/v1/system/config")
def update_pi_system_config(req: PiSystemConfigUpdateRequest):
    """Ghi cấu hình từ Web xuống settings.yaml trên Pi 5 và áp dụng nóng (hot-apply) vào runtime."""
    import socket as _socket
    import yaml

    path = _pi_settings_yaml_path()
    raw = _read_pi_yaml_file(path)
    robot_cfg = raw.setdefault("robot", {})
    if not isinstance(robot_cfg, dict):
        robot_cfg = {}
        raw["robot"] = robot_cfg
    gpio_cfg = robot_cfg.setdefault("gpio", {})
    safety_cfg = robot_cfg.setdefault("safety", {})
    mqtt_cfg = robot_cfg.setdefault("mqtt", {})

    updates = req.model_dump(exclude_none=True)
    applied_fields: List[str] = []
    runtime_applied: List[str] = []

    if "robot_id" in updates:
        robot_cfg["id"] = str(updates["robot_id"]).strip()
        applied_fields.append("robot_id")
    if "robot_name" in updates:
        robot_cfg["name"] = str(updates["robot_name"]).strip()
        applied_fields.append("robot_name")
    if "default_speed_percent" in updates:
        spd = max(20, min(100, int(updates["default_speed_percent"])))
        gpio_cfg["default_speed_percent"] = spd
        applied_fields.append("default_speed_percent")
        motor = getattr(slam_core, "pi_motor", None)
        if motor is not None and hasattr(motor, "set_speed"):
            try:
                motor.set_speed(spd)
                runtime_applied.append("motor.speed")
            except Exception:
                pass
    if "invert_left_direction" in updates:
        val = bool(updates["invert_left_direction"])
        gpio_cfg["invert_left_direction"] = val
        applied_fields.append("invert_left_direction")
        motor = getattr(slam_core, "pi_motor", None)
        if motor is not None and hasattr(motor, "invert_left_direction"):
            motor.invert_left_direction = val
            runtime_applied.append("motor.invert_left_direction")
    if "invert_right_direction" in updates:
        val = bool(updates["invert_right_direction"])
        gpio_cfg["invert_right_direction"] = val
        applied_fields.append("invert_right_direction")
        motor = getattr(slam_core, "pi_motor", None)
        if motor is not None and hasattr(motor, "invert_right_direction"):
            motor.invert_right_direction = val
            runtime_applied.append("motor.invert_right_direction")

    safety_map = {
        "front_stop_cm": "forward",
        "rear_stop_cm": "backward",
        "left_stop_cm": "left",
        "right_stop_cm": "right",
    }
    safety = getattr(slam_core, "safety", None)
    for field_name, threshold_key in safety_map.items():
        if field_name in updates:
            val = round(max(5.0, min(150.0, float(updates[field_name]))), 1)
            safety_cfg[field_name] = val
            applied_fields.append(field_name)
            if safety is not None and hasattr(safety, "thresholds_cm"):
                safety.thresholds_cm[threshold_key] = val
                runtime_applied.append(f"safety.{threshold_key}")
    if "turn_clearance_cm" in updates:
        val = round(max(0.0, min(80.0, float(updates["turn_clearance_cm"]))), 1)
        safety_cfg["turn_clearance_cm"] = val
        applied_fields.append("turn_clearance_cm")
        if safety is not None and hasattr(safety, "turn_clearance_cm"):
            safety.turn_clearance_cm = val
            runtime_applied.append("safety.turn_clearance_cm")
    if "lidar_safety" in updates:
        val = bool(updates["lidar_safety"])
        safety_cfg["lidar_safety"] = val
        applied_fields.append("lidar_safety")
        if safety is not None and hasattr(safety, "lidar_clearances"):
            safety.lidar_clearances = slam_core.safety_clearances_cm if val else None
            runtime_applied.append("safety.lidar_safety")

    if "mqtt_enabled" in updates:
        mqtt_cfg["enabled"] = bool(updates["mqtt_enabled"])
        applied_fields.append("mqtt_enabled")
    if "mqtt_broker_host" in updates:
        mqtt_cfg["broker_host"] = str(updates["mqtt_broker_host"]).strip()
        applied_fields.append("mqtt_broker_host")
    if "mqtt_broker_port" in updates:
        mqtt_cfg["mqtt_broker_port"] = max(1, min(65535, int(updates["mqtt_broker_port"])))
        applied_fields.append("mqtt_broker_port")
    if "sensor_interval_sec" in updates:
        val = round(max(0.2, min(10.0, float(updates["sensor_interval_sec"]))), 2)
        mqtt_cfg["sensor_interval_sec"] = val
        applied_fields.append("sensor_interval_sec")
        bridge = getattr(slam_core, "mqtt_bridge", None)
        if bridge is not None and hasattr(bridge, "sensor_interval_sec"):
            bridge.sensor_interval_sec = val
            runtime_applied.append("mqtt.sensor_interval_sec")
    if "hardware_interval_sec" in updates:
        val = round(max(0.5, min(30.0, float(updates["hardware_interval_sec"]))), 2)
        mqtt_cfg["hardware_interval_sec"] = val
        applied_fields.append("hardware_interval_sec")
        bridge = getattr(slam_core, "mqtt_bridge", None)
        if bridge is not None and hasattr(bridge, "hardware_interval_sec"):
            bridge.hardware_interval_sec = val
            runtime_applied.append("mqtt.hardware_interval_sec")

    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(".yaml.tmp")
    tmp_path.write_text(yaml.safe_dump(raw, sort_keys=False, allow_unicode=True), encoding="utf-8")
    tmp_path.replace(path)

    verified_raw = _read_pi_yaml_file(path)
    verified_cfg = _extract_pi_config_dict(verified_raw)
    logger.info("⚙️ Đã cập nhật cấu hình Pi 5 từ Web: fields=%s runtime=%s", applied_fields, runtime_applied)
    return {
        "status": "SUCCESS",
        "source": "pi5_http_api",
        "config_path": str(path),
        "hostname": _socket.gethostname(),
        "mac_addresses": _read_pi_network_macs(),
        "applied_fields": applied_fields,
        "runtime_applied": runtime_applied,
        "verified_from_disk": True,
        "config": verified_cfg,
        "updated_at": round(time.time(), 3),
    }


@app.post("/api/v1/system/restart")
async def restart_system():
    """Khởi động lại toàn bộ tiến trình điều khiển robot."""
    def _do_exit():
        time.sleep(0.5)
        os._exit(0)
    threading.Thread(target=_do_exit, daemon=True).start()
    return {"status": "SUCCESS", "message": "Đang khởi động lại tiến trình robot..."}


@app.post("/api/v1/map/reset_map")
async def reset_map():
    slam_core.reset_map()
    return {"status": "SUCCESS", "message": "Đã xóa trắng bản đồ 2D Occupancy Grid"}


class SaveMapRequest(BaseModel):
    name: Optional[str] = "floor1_map"


@app.post("/api/v1/map/save")
async def save_map_endpoint(req: Optional[SaveMapRequest] = None):
    map_name = (req.name if req and req.name else None) or f"map_{int(time.time())}"
    try:
        res = slam_core.save_map(map_name)
    except SavedNameConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        return {"status": "FAILED", "message": str(exc)}
    return {
        "status": "SUCCESS",
        "message": f"Đã lưu bản đồ '{map_name}' thành công (JSON + ROS 2 YAML/PGM)",
        "data": res,
    }


@app.get("/api/v1/map/saved_list")
async def get_saved_maps():
    maps = slam_core.list_saved_maps()
    return {
        "status": "SUCCESS",
        "maps": maps,
        "count": len(maps),
        "map_mode": slam_core.map_mode,
        "is_map_locked": slam_core.is_map_locked,
        "active_map_name": slam_core.active_map_name,
    }


class LoadMapRequest(BaseModel):
    name: str


class MapModeRequest(BaseModel):
    mode: str


@app.post("/api/v1/map/load")
async def load_map_endpoint(req: LoadMapRequest):
    ok = slam_core.load_map(req.name)
    if ok:
        return {"status": "SUCCESS", "message": f"Đã nạp bản đồ '{req.name}' vào hệ thống"}
    return {"status": "FAILED", "message": f"Không tìm thấy hoặc không đọc được bản đồ '{req.name}'"}


@app.post("/api/v1/map/mode")
async def set_map_mode(req: MapModeRequest):
    """Chuyen ro rang giua Mapping va Navigation, khong dung toggle mo ho."""
    mode = (req.mode or "").strip().upper()
    if mode not in ("MAPPING", "NAVIGATION"):
        return {"status": "FAILED", "message": "mode phải là MAPPING hoặc NAVIGATION"}

    with slam_core._lock:
        if mode == "MAPPING":
            slam_core.map_mode = "MAPPING"
            slam_core.is_map_locked = False
        else:
            slam_core.static_grid_data = list(slam_core.grid_data)
            slam_core.map_mode = "NAVIGATION"
            slam_core.is_map_locked = True

    return {
        "status": "SUCCESS",
        "map_mode": slam_core.map_mode,
        "is_map_locked": slam_core.is_map_locked,
        "active_map_name": slam_core.active_map_name,
    }


@app.delete("/api/v1/map/saved/{name}")
async def delete_map_endpoint(name: str):
    ok = slam_core.delete_map(name)
    if ok:
        return {"status": "SUCCESS", "message": f"Đã xóa bản đồ '{name}'"}
    return {"status": "FAILED", "message": f"Không tìm thấy bản đồ '{name}'"}


@app.post("/api/v1/map/scan_360")
async def start_scan_360():
    if not slam_core.scan_room_360():
        raise HTTPException(status_code=409, detail="Robot đang bận hoặc đang khóa E-STOP.")
    return {"status": "SUCCESS", "message": "Đang quét toàn cảnh tại chỗ."}


class TeleopCommandRequest(BaseModel):
    command: str  # forward, backward, left, right, stop
    speed: Optional[int] = 30


TELEOP_PWM_MIN = 15
TELEOP_PWM_MAX = 50
TELEOP_PWM_FORWARD = 25
TELEOP_PWM_TURN = 32


def _clamp_teleop_pwm(speed: Optional[int], default: int) -> int:
    raw = default if speed is None else int(speed)
    return max(TELEOP_PWM_MIN, min(TELEOP_PWM_MAX, raw))


@app.post("/api/v1/map/teleop")
async def teleop_control(req: TeleopCommandRequest):
    cmd = req.command.strip().lower()
    if cmd not in ("forward", "backward", "left", "right", "stop"):
        raise HTTPException(status_code=422, detail="Lệnh di chuyển không hợp lệ.")
    if cmd != "stop" and slam_core.emergency_stopped:
        raise HTTPException(status_code=409, detail="Robot đang khóa E-STOP.")
    if cmd == "stop" or (slam_core._motion_thread and slam_core._motion_thread.is_alive()):
        slam_core.cancel_motion()
    default = TELEOP_PWM_TURN if cmd in ("left", "right") else TELEOP_PWM_FORWARD
    sent = await asyncio.to_thread(
        slam_core.send_motor_command, cmd, speed=_clamp_teleop_pwm(req.speed, default))
    if not sent:
        raise HTTPException(status_code=503, detail="Pi chưa xác nhận lệnh hoặc khóa an toàn đã chặn.")
    return {"status": "SUCCESS", "command": cmd}


@app.post("/api/v1/map/navigate")
async def navigate_to_point(req: NavigateGoalRequest):
    # Lap duong A* co the mat ~1s tren Pi => chay ngoai event loop
    result = await asyncio.to_thread(
        slam_core.navigate_to, req.target_x, req.target_y, req.speed, req.linear_speed
    )
    if not result.get("ok"):
        return {
            "status": "REJECTED",
            "message": result.get("message", "Không lập được đường đi"),
            "target_x": req.target_x,
            "target_y": req.target_y,
        }
    return {
        "status": "SUCCESS",
        "message": f"Robot đang tự hành tới (X={req.target_x:.2f}m, Y={req.target_y:.2f}m)",
        "detail": result.get("message"),
        "path": result.get("path", []),
        "target_x": req.target_x,
        "target_y": req.target_y,
    }


class NavZonesRequest(BaseModel):
    zones: List[Dict[str, Any]] = []


@app.post("/api/v1/map/zones")
async def set_nav_zones(req: NavZonesRequest):
    """Web Admin gui vung KEEP_OUT / SPEED_ZONE / NO_STOP cua map dang dung."""
    count = slam_core.set_nav_zones(req.zones)
    return {"status": "SUCCESS", "count": count}


@app.post("/api/v1/map/set_pose")
async def set_initial_pose(req: SetPoseRequest):
    """Đặt vị trí ban đầu của robot trên bản đồ đã quét (giống 2D Pose Estimate của RViz)."""
    result = await asyncio.to_thread(slam_core.set_pose, req.x, req.y, req.yaw, req.refine)
    return {"status": "SUCCESS", **result}


@app.post("/api/v1/map/localize")
async def localize_current_pose():
    """Khớp vòng quét LiDAR hiện tại với bản đồ quanh pose hiện tại (tự mở rộng toàn bản đồ nếu lệch nặng)."""
    result = await asyncio.to_thread(slam_core.localize_pose)
    return {"status": "SUCCESS", **result}


@app.post("/api/v1/map/relocalize")
async def relocalize_global_pose():
    """Tự tìm lại vị trí robot trên toàn bản đồ (dùng khi xe bị bê đi chỗ khác)."""
    result = await asyncio.to_thread(slam_core.relocalize_global)
    return {"status": "SUCCESS", **result}


# ─── FRONTIER EXPLORATION ────────────────────────────────────────────────────

@app.post("/api/v1/map/explore/start")
async def start_exploration(req: Optional[ExploreStartRequest] = None):
    auto_save = req.auto_save if req else True
    save_name = req.save_name if req else "auto_explored_map"
    if not slam_core.start_exploration(auto_save=auto_save, save_name=save_name):
        raise HTTPException(status_code=409, detail="Robot đang bận, đang khóa E-STOP hoặc thiếu encoder.")
    return {
        "status": "SUCCESS",
        "message": "Robot đang bắt đầu khám phá tự động (Frontier Exploration)",
        "auto_save": auto_save,
        "save_name": save_name,
    }


@app.post("/api/v1/map/explore/stop")
async def stop_exploration():
    if not await asyncio.to_thread(slam_core.stop_exploration):
        raise HTTPException(status_code=503, detail="Pi chưa xác nhận lệnh dừng.")
    return {"status": "SUCCESS", "message": "Đã dừng khám phá tự động"}


@app.post("/api/v1/map/emergency_stop")
async def emergency_stop():
    slam_core.cancel_motion(True)
    bridge = slam_core.mqtt_bridge
    if bridge is not None and slam_core.safety is not None:
        if bridge.emergency_stop():
            return {"status": "SUCCESS", "emergency_stopped": True}
    elif bridge is not None:
        if await asyncio.to_thread(bridge.publish_motion, "emergency_stop"):
            return {"status": "SUCCESS", "emergency_stopped": True}
    else:
        slam_core._pending_estop = True
        slam_core._brake()
    raise HTTPException(status_code=503, detail="Chưa xác nhận được khóa E-STOP trên Pi.")


@app.get("/api/v1/map/explore/status")
async def get_explore_status():
    return {
        "status": "SUCCESS",
        "is_exploring": slam_core.is_exploring,
        "robot_status": slam_core.status,
        "explored_count": len(slam_core.explored_frontiers),
        "linear_velocity": round(slam_core.linear_velocity, 2),
        "angular_velocity": round(slam_core.angular_velocity, 1),
    }


# ─── STATIC OVERLAY MAP ──────────────────────────────────────────────────────

@app.post("/api/v1/map/overlay/load")
async def load_overlay(req: OverlayLoadRequest):
    safe_name = "".join(c for c in req.map_name if c.isalnum() or c in ("_", "-")).strip()
    candidates = [
        os.path.join(MAPS_DIR, f"{safe_name}.json"),
        os.path.join(MAPS_DIR, f"{safe_name}_overlay.json"),
    ]
    if safe_name.endswith("_overlay"):
        base_name = safe_name[:-8]
        candidates.append(os.path.join(MAPS_DIR, f"{base_name}.json"))
    
    overlay_path = None
    for c in candidates:
        if os.path.exists(c):
            overlay_path = c
            break

    if not overlay_path:
        return {"status": "FAILED", "message": f"Không tìm thấy overlay map '{safe_name}' (đã tìm trong {MAPS_DIR})"}

    ok = slam_core.load_overlay_map(overlay_path)
    if ok:
        return {"status": "SUCCESS", "message": f"Đã nạp overlay map từ '{os.path.basename(overlay_path)}'",
                "waypoints": slam_core._overlay_waypoints,
                "zones": slam_core._overlay_zones}
    return {"status": "FAILED", "message": f"Không thể giải mã file overlay '{safe_name}'"}


@app.post("/api/v1/map/overlay/disable")
async def disable_overlay():
    slam_core._overlay_active = False
    return {"status": "SUCCESS", "message": "Đã tắt overlay map"}


@app.post("/api/v1/map/layout/3x5m")
async def create_layout_3x5m():
    """Khởi tạo nhanh Layout Cứng 3m x 5m, cố định 4 bức tường và bật chế độ mở sương mù."""
    res = slam_core.init_fixed_layout_3x5m("phong_3x5m")
    return {"status": "SUCCESS", "message": "Đã khởi tạo Layout Cứng 3m x 5m", "data": res}


@app.get("/api/v1/map/overlay/template")
async def create_overlay_template(name: str = "floor_plan"):
    path = slam_core.save_overlay_template(name)
    return {"status": "SUCCESS", "message": f"Đã tạo template tại {path}", "path": path}


@app.get("/api/v1/map/merged")
async def get_merged_map():
    """Trả về bản đồ đã merge LiDAR + Overlay."""
    merged = slam_core.merge_maps()
    meta = slam_core.get_grid_map()
    waypoints = slam_core._overlay_waypoints if slam_core._overlay_active else []
    zones = slam_core._overlay_zones if slam_core._overlay_active else []
    return {
        "status": "SUCCESS",
        "width": meta["width"],
        "height": meta["height"],
        "resolution": meta["resolution"],
        "origin_x": meta["origin_x"],
        "origin_y": meta["origin_y"],
        "grid_data": merged,
        "overlay_active": slam_core._overlay_active,
        "waypoints": waypoints,
        "zones": zones,
    }


# ─── WORKFLOW ENGINE ──────────────────────────────────────────────────────────

@app.get("/api/v1/workflow/list")
async def list_workflows():
    wfs = slam_core.list_workflows()
    return {"status": "SUCCESS", "workflows": wfs, "count": len(wfs)}


@app.post("/api/v1/workflow/create")
async def create_workflow(req: WorkflowCreateRequest):
    wf_dict = req.dict()
    try:
        wid = slam_core.save_workflow(wf_dict)
    except SavedNameConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {"status": "SUCCESS", "message": f"Đã lưu workflow '{req.name}'", "id": wid}


@app.post("/api/v1/workflow/execute/{wid}")
async def execute_workflow(wid: str):
    ok = slam_core.execute_workflow(wid)
    if ok:
        return {"status": "SUCCESS", "message": f"Đang thực thi workflow '{wid}'"}
    raise HTTPException(status_code=409, detail="Workflow không tồn tại, robot đang bận hoặc đang khóa E-STOP.")


@app.post("/api/v1/workflow/stop")
async def stop_workflow():
    if not await asyncio.to_thread(slam_core.stop_workflow):
        raise HTTPException(status_code=503, detail="Pi chưa xác nhận lệnh dừng.")
    return {"status": "SUCCESS", "message": "Đã dừng workflow"}


@app.delete("/api/v1/workflow/{wid}")
async def delete_workflow(wid: str):
    ok = slam_core.delete_workflow(wid)
    if ok:
        return {"status": "SUCCESS", "message": f"Đã xóa workflow '{wid}'"}
    return {"status": "FAILED", "message": f"Không tìm thấy workflow '{wid}'"}


@app.get("/api/v1/workflow/status")
async def workflow_status():
    return {
        "status": "SUCCESS",
        "is_running": slam_core.is_workflow_running,
        "progress": slam_core.workflow_progress,
        "robot_status": slam_core.status,
    }


try:
    from scripts.ros2_ws_frame import build_ros2_sensor_frame
except ImportError:
    from ros2_ws_frame import build_ros2_sensor_frame


@app.websocket("/api/v1/map/ws")
async def map_ws_endpoint(websocket: WebSocket):
    await websocket.accept()
    logger.info("🔌 Web Admin LiDAR Canvas đã kết nối WebSocket")
    ros2_consumer = websocket.query_params.get("consumer", "").lower() == "ros2"
    sampler = receiver = None
    summary = websocket.query_params.get("consumer") == "admin-summary"
    ws_cycle = 0
    last_ros2_scan_id = None
    last_ros2_enc_seq = None
    last_ros2_send_at = 0.0

    if not slam_core.is_running:
        if slam_core.connect():
            slam_core.start_scanning()

    if ros2_consumer:
        bridge = getattr(slam_core, "mqtt_bridge", None)
        robot = getattr(bridge, "robot_id", None)
        if robot and websocket.query_params.get("wifi_pose") == "1" and not websocket.headers.get("origin"):
            local_bridge = websocket.client and websocket.client.host in ("127.0.0.1", "::1")
            sampler = PoseSampler(wifi_heatmap, robot)
            receiver = asyncio.create_task(sampler.receive(websocket))
        # SLAM Toolbox dang nhan scan: tat SLAM noi bo (che do auto) de Pi chi doc LiDAR.
        with slam_core._lock:
            slam_core.external_slam_consumers += 1
        logger.info(
            f"🤖 Bridge ROS 2 đã kết nối ({slam_core.external_slam_consumers}); "
            f"SLAM nội bộ Pi: {'BẬT' if slam_core.internal_slam_enabled() else 'TẮT'}"
        )

    try:
        while True:
            if summary:
                # The admin map uses ROS map-frame scans and only needs this Pi's battery and port.
                percent = pi_battery_estimator.snapshot()["percent"]
                await websocket.send_json({"battery": None if percent is None else round(percent),
                                           "hardware_info": {"port": slam_core.port}})
                eco = getattr(getattr(slam_core, "mqtt_bridge", None), "eco", None)
                await asyncio.sleep(4 if bandwidth_limited() or (eco and eco.active) else 1)
                continue
            scans = slam_core.get_latest_scans()

            encoders_payload = {}
            esp_reader = getattr(slam_core, "esp32_reader", None)
            snap = esp_reader.latest() if (esp_reader and hasattr(esp_reader, "latest")) else None
            if snap and snap.encoders:
                encoders_payload = snap.encoders

            yaw_rate_dps = 0.0
            imu_available = bool(
                snap and getattr(snap, "mpu_available", False)
                and getattr(snap, "yaw_rate_dps", None) is not None
            )
            if imu_available and snap is not None:
                yaw_rate_dps = float(snap.yaw_rate_dps)

            # ROS 2 chỉ cần scan mới + encoder/IMU; không gửi lặp lại cùng một vòng scan
            # ở 25 Hz để giảm ~75% băng thông Wi-Fi yếu (FPTU_Students) và tránh dồn gói TCP.
            if ros2_consumer:
                now_mono = time.monotonic()
                enc_seq = getattr(snap, "sequence", None) if encoders_payload else None
                enc_rx = getattr(snap, "received_at", None) if snap else None
                frame_text, last_ros2_scan_id, last_ros2_enc_seq = build_ros2_sensor_frame(
                    scan_id=slam_core.last_scan_time,
                    scan_points=scans,
                    encoder_sequence=enc_seq,
                    encoder_received_at=enc_rx,
                    encoders=encoders_payload,
                    yaw_rate_dps=yaw_rate_dps,
                    imu_available=imu_available,
                    scan_age_sec=(
                        max(0.0, time.time() - slam_core.last_scan_time)
                        if slam_core.last_scan_time else None
                    ),
                    encoder_age_sec=(
                        max(0.0, now_mono - enc_rx)
                        if enc_rx is not None
                        else None
                    ),
                    last_sent_scan_id=last_ros2_scan_id,
                    last_sent_encoder_seq=last_ros2_enc_seq,
                    elapsed_since_last_send_sec=now_mono - last_ros2_send_at,
                )
                if frame_text is not None:
                    await websocket.send_text(frame_text)
                    last_ros2_send_at = now_mono
                if sampler and not receiver.done():
                    # When both bridges are present, only the selected controller can supply a pose.
                    if getattr(bridge, "controller", None) == ("pi" if local_bridge else "wsl"):
                        probe = sampler.probe(now_mono)
                        if probe:
                            await websocket.send_json(probe)
                    else:
                        sampler.issued = None
                await asyncio.sleep(0.04)
                continue

            front_cm = round(slam_core.get_front_distance() * 100, 1) if slam_core.get_front_distance() < 90 else None
            rear_cm = round(slam_core.get_rear_distance() * 100, 1) if slam_core.get_rear_distance() < 90 else None
            left_cm = round(slam_core.get_left_distance() * 100, 1) if slam_core.get_left_distance() < 90 else None
            right_cm = round(slam_core.get_right_distance() * 100, 1) if slam_core.get_right_distance() < 90 else None

            # Kết hợp dữ liệu cảm biến siêu âm ESP32 khi LiDAR chưa kịp quét hoặc bị che
            if snap and snap.distances:
                if front_cm is None and snap.distances.get("front") is not None:
                    front_cm = round(snap.distances["front"], 1)
                if rear_cm is None and snap.distances.get("rear") is not None:
                    rear_cm = round(snap.distances["rear"], 1)
                if left_cm is None and snap.distances.get("left") is not None:
                    left_cm = round(snap.distances["left"], 1)
                if right_cm is None and snap.distances.get("right") is not None:
                    right_cm = round(snap.distances["right"], 1)

            battery_est = pi_battery_estimator.snapshot()
            battery_percent = None if battery_est["percent"] is None else round(battery_est["percent"])

            payload = {
                "type": "telemetry_update",
                "source": "REAL_RPLIDAR_A1M8_PI5" if scans else "RPLIDAR_NO_LIVE_SCAN",
                "device_info": slam_core.device_info,
                "robot_pose": {
                    "x": round(slam_core.robot_x, 2),
                    "y": round(slam_core.robot_y, 2),
                    "yaw": round(slam_core.robot_yaw, 1),
                },
                "battery": battery_percent,
                "linear_velocity": round(slam_core.linear_velocity, 2),
                "angular_velocity": round(slam_core.angular_velocity, 1),
                "status": slam_core.status,
                "is_exploring": slam_core.is_exploring,
                "is_workflow_running": slam_core.is_workflow_running,
                "workflow_progress": slam_core.workflow_progress,
                "overlay_active": slam_core._overlay_active,
                "overlay_waypoints": slam_core._overlay_waypoints if slam_core._overlay_active else [],
                "scan_points": scans,
                "scan_id": slam_core.last_scan_time,
                "encoders": encoders_payload,
                "encoder_sequence": getattr(snap, "sequence", None) if snap else None,
                "yaw_rate_dps": yaw_rate_dps,
                "map_mode": slam_core.map_mode,
                "is_map_locked": slam_core.is_map_locked,
                "active_map_name": slam_core.active_map_name,
                "nav_path": (
                    [[round(px, 3), round(py, 3)] for px, py in slam_core.nav_path[slam_core.nav_path_index:]]
                    if slam_core.is_navigating else []
                ),
                "nav_zone_count": len(slam_core.nav_zones),
                "safety": {
                    "front_cm": front_cm,
                    "rear_cm": rear_cm,
                    "left_cm": left_cm,
                    "right_cm": right_cm,
                    "alert": getattr(slam_core, "last_safety_alert", ""),
                },
                # Chi can metadata; khong copy ca grid 640k o moi 40ms (giu lock, ton CPU Pi).
                "grid_metadata": {
                    "width": slam_core.grid_width,
                    "height": slam_core.grid_height,
                    "resolution": slam_core.resolution,
                    "origin_x": slam_core.origin_x,
                    "origin_y": slam_core.origin_y,
                },
                "internal_slam": slam_core.internal_slam_enabled(),
            }

            # Không gửi 800x800 JSON 25Hz — payload đó làm nghẽn TF/RobotModel trên RViz.
            ws_cycle += 1
            if ws_cycle % 5 == 1:
                with slam_core._lock:
                    payload["grid_sparse"] = slam_core._grid_sparse_payload()

            await websocket.send_text(json.dumps(payload))
            await asyncio.sleep(0.04)  # 25 Hz

    except WebSocketDisconnect:
        logger.info("🔌 Web Admin LiDAR Canvas ngắt kết nối WebSocket")
    finally:
        if ros2_consumer:
            if receiver:
                receiver.cancel()
                await asyncio.gather(receiver, return_exceptions=True)
            with slam_core._lock:
                slam_core.external_slam_consumers = max(0, slam_core.external_slam_consumers - 1)
            logger.info(
                f"🤖 Bridge ROS 2 ngắt kết nối; SLAM nội bộ Pi: "
                f"{'BẬT' if slam_core.internal_slam_enabled() else 'TẮT'}"
            )


def run_lidar_server(host="0.0.0.0", port=8000):
    if not HAS_FASTAPI or not isinstance(app, FastAPI):
        # Without this guard the LiDAR still connects and spins, then
        # uvicorn.run() dies on None and port 8000 silently never opens.
        raise RuntimeError(
            "Thiếu fastapi/uvicorn nên API cổng 8000 không chạy được. Cài trên Pi: "
            "sudo apt install -y python3-fastapi python3-uvicorn python3-websockets python3-pydantic"
        )
    standalone = None
    if slam_core.pi_motor is None:
        from pi_mqtt import PiServiceClient
        standalone = PiServiceClient("lidar")
        standalone.start()
        slam_core.mqtt_bridge = standalone
    try:
        slam_core.connect()
        slam_core.start_scanning()
        uvicorn.run(app, host=host, port=port, log_level="warning")
    finally:
        if standalone:
            standalone.close()


if __name__ == "__main__":
    run_lidar_server()
