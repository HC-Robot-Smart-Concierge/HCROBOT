"""Control the local WSL2 ROS 2 mapping/navigation runtime from the web API."""

from __future__ import annotations

import copy
import logging
import os
import re
import shutil
import socket
import subprocess
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path, PurePosixPath
from typing import Optional
from urllib.parse import urlencode

from app.core.config import settings

from .ros2_map_utils import (
    KEEPOUT_NEAR_M,
    KEEPOUT_SOFT_BAND_M,
    KEEPOUT_SOFT_DECAY,
    ZONE_HARD_MARGIN_M,
    Ros2RuntimeError,
    build_keepout_pixels,
    build_speed_pixels,
    export_pgm_to_json,
    keepout_value,
    load_map_grid,
    read_pgm_stats,
    write_mask_files,
    zone_cells,
)

logger = logging.getLogger(__name__)

# Tu quet: SLAM active + cho cam bien (toi 30 lan) + /map + Nav2 + dem nguoc 10 s ~ 1-2 phut.
EXPLORE_START_GUARD_SEC = 150.0
STATUS_CACHE_TTL_SEC = 2.0
RUNTIME_ISSUE_TAIL_BYTES = 16384
MAX_RUNTIME_ISSUES = 12

_RUNTIME_ISSUE_RULES = (
    (
        re.compile(r"Mapper FATAL ERROR", re.IGNORECASE),
        "ERROR",
        "ROS 2 · SLAM Toolbox",
        "ROS 2 · SLAM Toolbox",
        "SLAM Toolbox gặp lỗi nghiêm trọng khi khớp bản đồ và đã dừng.",
        "SLAM Toolbox encountered a fatal scan-matching error and stopped.",
        "Kiểm tra cấu hình slam_toolbox_params.yaml rồi khởi động lại phiên quét map.",
        "Check slam_toolbox_params.yaml and restart the mapping session.",
    ),
    (
        re.compile(r"process has died \[pid \d+, exit code -(?!15\b)\d+", re.IGNORECASE),
        "ERROR",
        "ROS 2 · Tiến trình",
        "ROS 2 · Process Crash",
        "Một tiến trình ROS 2 vừa dừng đột ngột trong lúc hoạt động.",
        "A ROS 2 process exited unexpectedly during operation.",
        "Kiểm tra chi tiết kỹ thuật và khởi động lại phiên SLAM/Nav2.",
        "Inspect technical details and restart the SLAM/Nav2 session.",
    ),
    (
        re.compile(r"Transform data too old|Failed to transform", re.IGNORECASE),
        "WARNING",
        "ROS 2 · Đồng bộ TF",
        "ROS 2 · TF Sync",
        "Dữ liệu tọa độ TF (map -> odom) bị trễ khiến Nav2 tạm hủy chặng.",
        "TF transform (map -> odom) is stale; Nav2 aborted the current segment.",
        "Kiểm tra SLAM Toolbox còn hoạt động và đường truyền LiDAR từ Pi 5 ổn định.",
        "Verify SLAM Toolbox is running and the Pi 5 LiDAR stream is stable.",
    ),
    (
        re.compile(r"XE ĐỨNG YÊN \d+s", re.IGNORECASE),
        "WARNING",
        "ROS 2 · An toàn di chuyển",
        "ROS 2 · Motion Safety",
        "Xe đang bị khóa an toàn đứng yên dù có lệnh di chuyển.",
        "Robot is held stationary by safety lock despite active motion command.",
        "Kiểm tra vật cản trước/sau hoặc cảm biến siêu âm và LiDAR quanh xe.",
        "Check obstacles around the robot and verify sonar/LiDAR readings.",
    ),
    (
        re.compile(r"Nav2 báo thất bại|Goal failed", re.IGNORECASE),
        "WARNING",
        "ROS 2 · Điều hướng Nav2",
        "ROS 2 · Nav2 Navigation",
        "Nav2 không thể hoàn thành điểm đích hiện tại và đang thử phương án khác.",
        "Nav2 failed to reach the current goal and is attempting recovery.",
        "Kiểm tra lối đi có bị hẹp/chắn vật cản không.",
        "Check whether the path is blocked or too narrow.",
    ),
    (
        re.compile(r"Service /slam_toolbox/\w+ chưa sẵn sàng|Khong nhan /map tu SLAM", re.IGNORECASE),
        "ERROR",
        "ROS 2 · SLAM Toolbox",
        "ROS 2 · SLAM Toolbox",
        "SLAM Toolbox chưa sẵn sàng phát bản đồ /map.",
        "SLAM Toolbox is not ready or failed to publish /map.",
        "Dừng và bật lại chế độ quét map để khởi động lại SLAM Toolbox.",
        "Stop and restart mapping mode to reinitialize SLAM Toolbox.",
    ),
)

_HARMLESS_SHUTDOWN_RE = re.compile(
    r"signal_handler\(SIGINT/SIGTERM\)|context cannot be slept with because it's invalid",
    re.IGNORECASE,
)


def _read_log_tail(path: Path, max_bytes: int = RUNTIME_ISSUE_TAIL_BYTES) -> str:
    try:
        with path.open("rb") as log:
            size = log.seek(0, os.SEEK_END)
            log.seek(max(0, size - max_bytes))
            data = log.read()
    except OSError:
        return ""
    encoding = "utf-16-le" if b"\0" in data else "utf-8-sig"
    return data.decode(encoding, errors="replace").strip("\ufeff")


def _is_teardown_line(lines: list[str], index: int) -> bool:
    """Ignore Jazzy slam_toolbox SIGABRT teardown noise right after SIGINT/SIGTERM."""
    window = lines[max(0, index - 35): min(len(lines), index + 3)]
    return any(_HARMLESS_SHUTDOWN_RE.search(line) for line in window)


def extract_runtime_issues(paths: list[Path], max_issues: int = MAX_RUNTIME_ISSUES) -> list[dict]:
    """Scan tail of active WSL ROS 2 stdout/stderr logs for real crashes and warnings."""
    issues: list[dict] = []
    seen_keys: set[str] = set()
    for path in paths:
        if not path or not path.is_file():
            continue
        lines = _read_log_tail(path).splitlines()
        for idx in range(len(lines) - 1, -1, -1):
            clean = lines[idx].strip()
            if not clean:
                continue
            for (
                pattern,
                level,
                source_vi,
                source_en,
                msg_vi,
                msg_en,
                hint_vi,
                hint_en,
            ) in _RUNTIME_ISSUE_RULES:
                if not pattern.search(clean):
                    continue
                if source_en == "ROS 2 · Process Crash" and _is_teardown_line(lines, idx):
                    break
                dedup_key = f"{source_en}:{msg_en}"
                if dedup_key in seen_keys:
                    break
                seen_keys.add(dedup_key)
                issues.append({
                    "id": f"ros2:{path.name}:{len(issues)}",
                    "level": level,
                    "source": source_vi,
                    "source_en": source_en,
                    "message": msg_vi,
                    "message_en": msg_en,
                    "suggestion": hint_vi,
                    "suggestion_en": hint_en,
                    "detail": f"{path.name}\n{clean[:360]}",
                })
                break
            if len(issues) >= max_issues:
                return issues
    return issues

__all__ = [
    "EXPLORE_START_GUARD_SEC",
    "KEEPOUT_NEAR_M",
    "KEEPOUT_SOFT_BAND_M",
    "KEEPOUT_SOFT_DECAY",
    "ZONE_HARD_MARGIN_M",
    "Ros2RuntimeError",
    "Ros2RuntimeService",
    "extract_runtime_issues",
    "ros2_runtime_service",
]


class Ros2RuntimeService:
    def __init__(self, project_root: Optional[Path] = None, distro: str = "Ubuntu-24.04"):
        self.project_root = (project_root or Path(__file__).resolve().parents[4]).resolve()
        self.distro = distro
        self.scripts_dir = self.project_root / "robot" / "ros2_configs"
        self.maps_dir = self.project_root / "robot" / "maps"
        self.runtime_dir = self.project_root / "output" / "runtime"
        self._lock = threading.Lock()
        self._status_lock = threading.Lock()
        self._status_cache: Optional[tuple[float, dict]] = None
        self._explore_guard = threading.Lock()
        self._stopping_exploration = 0
        self._launcher: Optional[subprocess.Popen] = None
        # (tien trinh, time.monotonic() luc bam) cua lan bat tu quet gan nhat - chan bam trung
        self._explore_launch: Optional[tuple[subprocess.Popen, float]] = None
        self._nav_launch: Optional[tuple[subprocess.Popen, str, float]] = None
        self._last_mode = "OFFLINE"
        self._last_map: Optional[str] = None
        self._active_log_paths: Optional[tuple[Path, Path]] = None

    @staticmethod
    def normalize_map_name(raw_name: str) -> str:
        safe_name = re.sub(r"[^A-Za-z0-9_-]+", "_", (raw_name or "").strip()).strip("_")
        if not safe_name:
            raise Ros2RuntimeError("Tên bản đồ không hợp lệ.")
        return safe_name[:80]

    @staticmethod
    def _to_wsl_path(path: Path) -> str:
        resolved = path.resolve()
        posix = resolved.as_posix()
        if len(posix) >= 3 and posix[1:3] == ":/":
            return f"/mnt/{posix[0].lower()}/{posix[3:]}"
        return posix

    @staticmethod
    def _port_open(port: int) -> bool:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.35):
                return True
        except OSError:
            return False

    @property
    def _creation_flags(self) -> int:
        return int(getattr(subprocess, "CREATE_NO_WINDOW", 0)) | int(
            getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        )

    @staticmethod
    def _mqtt_environment() -> dict[str, str]:
        # WSLENV passes credentials to the child without putting them in argv or logs.
        env = os.environ.copy()
        values = {
            "MQTT_ENABLED": str(settings.MQTT_ENABLED).lower(),
            "MQTT_BROKER_HOST": settings.mqtt_host,
            "MQTT_BROKER_PORT": str(settings.MQTT_BROKER_PORT),
            "MQTT_ROBOT_ID": settings.MQTT_ROBOT_ID,
            "MQTT_TOPIC_PREFIX": settings.MQTT_TOPIC_PREFIX,
            "MQTT_USERNAME": settings.MQTT_USERNAME or "",
            "MQTT_PASSWORD": settings.MQTT_PASSWORD or "",
        }
        env.update(values)
        entries = [key for key in env.get("WSLENV", "").split(":")
                   if key and key.split("/")[0] not in values]
        env["WSLENV"] = ":".join(entries + [f"{key}/u" for key in values])
        return env

    def _wsl_command(self, script_name: str, *args: str, env: Optional[dict] = None) -> list[str]:
        script_path = self.scripts_dir / script_name
        if not script_path.is_file():
            raise Ros2RuntimeError(f"Không tìm thấy script ROS 2: {script_path}")
        # Biến môi trường Windows không tự sang WSL: truyền qua `env K=V bash script`.
        launch_env = {
            "PI5_IP": os.getenv("PI5_IP") or settings.PI5_SSH_HOST,
            **(env or {}),
            "ROSBRIDGE_PORT": settings.ROSBRIDGE_PORT,
            "FOXGLOVE_PORT": settings.FOXGLOVE_PORT,
        }
        return [
            "wsl.exe",
            "-d",
            self.distro,
            "--",
            "env", *(f"{key}={value}" for key, value in launch_env.items()),
            "bash",
            self._to_wsl_path(script_path),
            *args,
        ]

    @staticmethod
    def _startup_log_tail(path: Path) -> str:
        try:
            with path.open("rb") as log:
                size = log.seek(0, os.SEEK_END)
                log.seek(max(0, size - 4096))
                data = log.read()
        except OSError:
            return ""
        encoding = "utf-16-le" if b"\0" in data else "utf-8-sig"
        return data.decode(encoding, errors="replace").strip("\ufeff\r\n \t")[-800:]

    def _spawn(
        self, script_name: str, *args: str, log_prefix: str,
        env: Optional[dict] = None, startup_check_sec: float = 0,
    ) -> int:
        self.runtime_dir.mkdir(parents=True, exist_ok=True)
        timestamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        stdout_path = self.runtime_dir / f"{log_prefix}-{timestamp}.out.log"
        stderr_path = self.runtime_dir / f"{log_prefix}-{timestamp}.err.log"
        command = self._wsl_command(script_name, *args, env=env)

        with self._lock:
            self._explore_launch = None  # script moi (map/nav/quet) thay the phien tu quet cu
            if script_name != "start_wsl_foxglove.sh":
                self._nav_launch = None
            stdout_handle = open(stdout_path, "a", encoding="utf-8")
            stderr_handle = open(stderr_path, "a", encoding="utf-8")
            try:
                launcher = subprocess.Popen(
                    command,
                    cwd=str(self.project_root),
                    env=self._mqtt_environment(),
                    stdin=subprocess.DEVNULL,
                    stdout=stdout_handle,
                    stderr=stderr_handle,
                    creationflags=self._creation_flags,
                )
            except OSError as exc:
                raise Ros2RuntimeError(f"Không thể khởi động WSL2: {exc}") from exc
            finally:
                stdout_handle.close()
                stderr_handle.close()

            if startup_check_sec:
                try:
                    exit_code = launcher.wait(timeout=startup_check_sec)
                except subprocess.TimeoutExpired:
                    pass
                else:
                    details = "\n".join(filter(None, (
                        self._startup_log_tail(stderr_path), self._startup_log_tail(stdout_path),
                    )))
                    if "E_ACCESSDENIED" in details:
                        raise Ros2RuntimeError(
                            "Windows từ chối mở Ubuntu WSL (E_ACCESSDENIED). "
                            "Hãy chạy backend từ phiên Windows đã cài Ubuntu-24.04 rồi thử lại."
                        )
                    suffix = f" {details}" if details else ""
                    raise Ros2RuntimeError(f"Tiến trình quét map đã thoát khi khởi động (mã {exit_code}).{suffix}")
            self._launcher = launcher
            self._active_log_paths = (stdout_path, stderr_path)
            self._invalidate_status_cache()

        return int(launcher.pid)

    def _invalidate_status_cache(self) -> None:
        self._status_cache = None

    def start_mapping(self) -> dict:
        pid = self._spawn("start_wsl_slam.sh", log_prefix="foxglove-mapping-web")
        self._last_mode = "MAPPING"
        self._last_map = None
        return {
            "status": "STARTING",
            "mode": "MAPPING",
            "pid": pid,
            "message": "Đang khởi động Slam Toolbox và Foxglove để quét bản đồ realtime.",
        }

    def start_exploration(self, raw_name: str, auto_save: bool = True) -> dict:
        """Xe THẬT tự đi quét map: SLAM + Nav2 + frontier explorer (start_wsl_slam.sh EXPLORE=1)."""
        safe_name = self.normalize_map_name(raw_name) if auto_save else ""
        launch = self._explore_launch
        if launch is not None:
            proc, started_at = launch
            elapsed = time.monotonic() - started_at
            if proc.poll() is None and elapsed < EXPLORE_START_GUARD_SEC:
                return {
                    "status": "ALREADY_STARTING",
                    "mode": "EXPLORING",
                    "map_name": self._last_map,
                    "pid": proc.pid,
                    "message": (
                        f"Robot đang khởi động tự quét từ lần bấm trước ({elapsed:.0f} s trước): bật SLAM, "
                        "kiểm tra Pi/LiDAR/encoder rồi đếm ngược 10 s. Không khởi động lại - chờ thêm."
                    ),
                }
        request_id = uuid.uuid4().hex
        with self._explore_guard:
            if self._stopping_exploration:
                raise Ros2RuntimeError("Đang dừng tự quét.")
            self._set_explore_request(request_id)
        env = {"EXPLORE": "1", "EXPLORE_SAVE": safe_name, "HCROBOT_EXPLORE_ID": request_id}
        if os.getenv("PI5_IP"):
            env["PI5_IP"] = os.environ["PI5_IP"]
        pid = self._spawn("start_wsl_slam.sh", log_prefix="explore-web", env=env, startup_check_sec=1.5)
        with self._explore_guard:
            if (self.runtime_dir / "explore-request").read_text(encoding="ascii").strip() != request_id:
                raise Ros2RuntimeError("Yêu cầu tự quét đã bị hủy khi đang khởi động.")
            if self._launcher is not None:
                self._explore_launch = (self._launcher, time.monotonic())
            self._last_mode = "EXPLORING"
            self._last_map = safe_name or None
        return {
            "status": "STARTING",
            "mode": "EXPLORING",
            "map_name": safe_name or None,
            "pid": pid,
            "message": (
                "Đang bật SLAM + Nav2. Kiểm tra cảm biến xong, robot sẽ TỰ CHẠY sau khoảng 10 giây "
                "đếm ngược. Bấm Dừng Quét hoặc E-STOP để dừng."
            ),
        }

    def _set_explore_request(self, request_id: str) -> None:
        # Shared with the WSL launcher, including while it waits for sensors or counts down.
        self.runtime_dir.mkdir(parents=True, exist_ok=True)
        (self.runtime_dir / "explore-request").write_text(request_id, encoding="ascii")

    def _send_mqtt_stop(self, robot_id=None) -> bool:
        try:
            from app.services.hardware.mqtt_bridge import mqtt_bridge
            result = mqtt_bridge.publish_confirmed_motion("stop", robot_id=robot_id)
            if result.get("ok"):
                return True
            logger.warning("Pi chưa xác nhận lệnh dừng MQTT: %s", result.get("reason"))
        except Exception:
            logger.exception("Không gửi được lệnh dừng MQTT")
        return False

    def stop_exploration(self, robot_id: Optional[str] = None) -> dict:
        """Brake immediately, then verify that WSL stopped producing commands and brake again."""
        with self._explore_guard:
            self._stopping_exploration += 1
        try:
            try:
                self._set_explore_request("cancelled")
                cancelled = True
            except OSError:
                logger.exception("Không thể hủy phiên tự quét đang khởi động")
                cancelled = False
            return self._stop_exploration_processes(robot_id, cancelled)
        finally:
            with self._explore_guard:
                self._stopping_exploration -= 1

    def _stop_exploration_processes(self, robot_id, cancelled):
        self._send_mqtt_stop(robot_id)
        kill_cmd = (
            "pkill -f '[f]rontier_explorer.py'; "
            "pkill -f '[n]avigation_launch.py'; "
            "killall -q controller_server planner_server behavior_server bt_navigator "
            "waypoint_follower lifecycle_manager; "
            "for i in {1..20}; do "
            "pgrep -f '[f]rontier_explorer.py|[n]avigation_launch.py|/[c]ontroller_server( |$)|/[b]ehavior_server( |$)' "
            ">/dev/null; rc=$?; [ $rc -eq 1 ] && exit 0; sleep 0.1; done; exit 1"
        )
        nav_stopped = False
        try:
            result = subprocess.run(
                # --exec passes the script directly to Bash. With "--" the
                # default WSL shell expands $? and $rc before pgrep runs.
                ["wsl.exe", "-d", self.distro, "--exec", "bash", "-lc", kill_cmd],
                capture_output=True, text=True, timeout=6, creationflags=self._creation_flags,
            )
            nav_stopped = cancelled and result.returncode == 0
        except (OSError, subprocess.TimeoutExpired) as exc:
            logger.warning("Không tắt được explorer/Nav2 trong WSL: %s", exc)
        motor_ack = self._send_mqtt_stop(robot_id)
        if nav_stopped:
            self._explore_launch = None
            self._last_mode = "MAPPING"
        self._invalidate_status_cache()
        confirmed = nav_stopped and motor_ack
        return {
            "status": "STOPPED" if confirmed else "STOP_UNCONFIRMED",
            "mode": self._last_mode,
            "nav_stopped": nav_stopped,
            "motor_acknowledged": motor_ack,
            "message": ("Đã tắt tự quét và Pi đã xác nhận lệnh dừng." if confirmed else
                        "Chưa xác nhận được cả dừng tự quét và phanh trên Pi. Hãy kiểm tra robot."),
        }

    _read_pgm_stats = staticmethod(read_pgm_stats)
    _zone_cells = staticmethod(zone_cells)
    _keepout_value = staticmethod(keepout_value)
    _write_mask = staticmethod(write_mask_files)

    @staticmethod
    def _validate_map_stats(stats: dict) -> None:
        if stats["known"] < 1:
            raise Ros2RuntimeError("Từ chối lưu vì bản đồ chưa nhận được dữ liệu tia quét nào.")

    def _export_pgm_to_json(self, pgm_path: Path, yaml_path: Path, safe_name: str) -> None:
        export_pgm_to_json(pgm_path, yaml_path, safe_name, self.maps_dir, self.project_root)

    def save_map(self, raw_name: str) -> dict:
        current_mode = self._detect_mode()
        if current_mode != "MAPPING":
            if current_mode == "NAVIGATION":
                raise Ros2RuntimeError(
                    "Đang ở NAVIGATION: /map là file tĩnh do map_server phát nên không thể ghi thêm layout. "
                    "Hãy bấm '1. Bắt Đầu Quét Map', lái robot quét đủ khu vực, rồi mới '2. Lưu & Khóa'."
                )
            raise Ros2RuntimeError(
                "SLAM Toolbox chưa chạy ở chế độ MAPPING. Hãy bấm '1. Bắt Đầu Quét Map' trước khi lưu."
            )
        safe_name = self.normalize_map_name(raw_name)
        timestamp = datetime.now().strftime("%Y%m%d%H%M%S%f")
        pending_name = f"pending_{safe_name}_{timestamp}"
        command = self._wsl_command("save_ros2_map.sh", pending_name, "--no-pause")
        try:
            completed = subprocess.run(
                command,
                cwd=str(self.project_root),
                capture_output=True,
                text=True,
                timeout=60,
                creationflags=self._creation_flags,
            )
        except subprocess.TimeoutExpired as exc:
            raise Ros2RuntimeError("Lưu map quá thời gian chờ 60 giây.") from exc
        except OSError as exc:
            raise Ros2RuntimeError(f"Không thể gọi WSL2 để lưu map: {exc}") from exc

        pending_yaml = self.maps_dir / f"{pending_name}.yaml"
        pending_pgm = self.maps_dir / f"{pending_name}.pgm"
        yaml_path = self.maps_dir / f"{safe_name}.yaml"
        pgm_path = self.maps_dir / f"{safe_name}.pgm"
        if completed.returncode != 0 or not pending_yaml.is_file() or not pending_pgm.is_file():
            pending_yaml.unlink(missing_ok=True)
            pending_pgm.unlink(missing_ok=True)
            details = (completed.stderr or completed.stdout or "Không có log lỗi").strip()
            raise Ros2RuntimeError(f"Không lưu được map ROS 2: {details[-800:]}")

        try:
            map_stats = self._read_pgm_stats(pending_pgm)
            self._validate_map_stats(map_stats)
            yaml_text = pending_yaml.read_text(encoding="utf-8")
            yaml_text = re.sub(r"(?m)^image:\s*.*$", f"image: {safe_name}.pgm", yaml_text, count=1)
            pending_yaml.write_text(yaml_text, encoding="utf-8")
            os.link(pending_pgm, pgm_path)
            try:
                os.link(pending_yaml, yaml_path)
            except OSError:
                pgm_path.unlink()
                raise

            static_dir = self.project_root / "backend" / "static" / "maps"
            if static_dir.is_dir():
                try:
                    shutil.copy2(pgm_path, static_dir / f"{safe_name}.pgm")
                    shutil.copy2(yaml_path, static_dir / f"{safe_name}.yaml")
                except Exception:
                    pass

            try:
                self._export_pgm_to_json(pgm_path, yaml_path, safe_name)
            except Exception as exc:
                logger.warning("Không xuất được JSON cho map '%s': %s", safe_name, exc)
        finally:
            pending_yaml.unlink(missing_ok=True)
            pending_pgm.unlink(missing_ok=True)

        self._last_map = safe_name
        self._invalidate_status_cache()
        return {
            "status": "SUCCESS",
            "mode": "VALIDATED",
            "map_name": safe_name,
            "yaml_path": str(yaml_path),
            "pgm_path": str(pgm_path),
            "map_stats": map_stats,
            "message": f"Đã lưu và xác thực bản đồ '{safe_name}', sẵn sàng chuyển sang Navigation.",
        }

    def keepout_mask_paths(self, safe_name: str) -> tuple[Path, Path]:
        mask_dir = self.maps_dir / "keepout"
        return mask_dir / f"{safe_name}.yaml", mask_dir / f"{safe_name}.pgm"

    def speed_mask_paths(self, safe_name: str) -> tuple[Path, Path]:
        mask_dir = self.maps_dir / "speed"
        return mask_dir / f"{safe_name}.yaml", mask_dir / f"{safe_name}.pgm"

    def _map_grid(self, safe_name: str) -> tuple[int, int, float, float, float]:
        """(rong, cao, do phan giai, goc x, goc y) cua map da luu - mask phai trung khit map."""
        return load_map_grid(self.maps_dir / f"{safe_name}.yaml", f"{safe_name}.pgm")

    def write_keepout_mask(self, raw_name: str, zones: list[dict], margin_m: float = ZONE_HARD_MARGIN_M) -> dict:
        """Tao mask Keepout Filter cho Nav2 tu cac vung KEEP_OUT cua map."""
        safe_name = self.normalize_map_name(raw_name)
        grid = self._map_grid(safe_name)
        pixels, count = build_keepout_pixels(zones, grid, margin_m)
        paths = self.keepout_mask_paths(safe_name)
        self._write_mask(paths, grid, pixels, "raw")
        logger.info("Keepout mask '%s': %d vùng KEEP_OUT", safe_name, count)
        return {"map_name": safe_name, "keepout_zones": count, "mask_yaml": str(paths[0])}

    def write_speed_mask(self, raw_name: str, zones: list[dict], margin_m: float = ZONE_HARD_MARGIN_M) -> dict:
        """Tao mask Speed Filter cho Nav2 tu cac vung SPEED_ZONE."""
        safe_name = self.normalize_map_name(raw_name)
        grid = self._map_grid(safe_name)
        pixels, count = build_speed_pixels(zones, grid, margin_m)
        paths = self.speed_mask_paths(safe_name)
        self._write_mask(paths, grid, pixels, "raw")
        logger.info("Speed mask '%s': %d vùng SPEED_ZONE", safe_name, count)
        return {"map_name": safe_name, "speed_zones": count, "speed_mask_yaml": str(paths[0])}

    def write_zone_masks(self, raw_name: str, zones: list[dict]) -> dict:
        """Ghi ca mask vung cam (KEEP_OUT) va mask gioi han toc do (SPEED_ZONE) cho Nav2."""
        return {**self.write_keepout_mask(raw_name, zones), **self.write_speed_mask(raw_name, zones)}

    def _active_navigation_yaml(self) -> Optional[str]:
        cmd = (
            "export ROS_DOMAIN_ID=0; source /opt/ros/jazzy/setup.bash; "
            "val=$(timeout 6 ros2 param get --no-daemon /map_server yaml_filename 2>/dev/null "
            "| sed -n 's/^String value is: //p' | head -n 1); "
            "if [ -n \"$val\" ]; then printf 'String value is: %s\\n' \"$val\"; exit 0; fi; "
            "nav_pid=$(pgrep -f '[n]avigation_launch\\.py' | head -n 1); "
            "if [ -n \"$nav_pid\" ] && [ -r \"/proc/$nav_pid/cmdline\" ]; then "
            "val=$(tr '\\0' '\\n' < \"/proc/$nav_pid/cmdline\" | sed -n 's/^map:=//p' | head -n 1); "
            "if [ -n \"$val\" ]; then printf 'String value is: %s\\n' \"$val\"; fi; fi"
        )
        try:
            result = subprocess.run(
                ["wsl.exe", "-d", self.distro, "--exec", "bash", "-lc", cmd],
                capture_output=True, text=True, timeout=8, creationflags=self._creation_flags,
            )
        except (OSError, subprocess.TimeoutExpired):
            return None
        if result.returncode == 0:
            # Fast DDS can write diagnostic lines to stdout before the parameter value.
            prefix = "String value is: "
            for line in result.stdout.splitlines():
                if line.startswith(prefix):
                    return line.removeprefix(prefix)
        return None

    def reload_zone_masks(self, raw_name: str) -> dict:
        """Nav2 dang chay thi nap lai cac mask ngay (khong can khoi dong lai Navigation)."""
        safe_name = self.normalize_map_name(raw_name)
        servers = {
            "keepout": ("filter_mask_server", self.keepout_mask_paths(safe_name)[0]),
            "speed": ("speed_mask_server", self.speed_mask_paths(safe_name)[0]),
        }
        reloaded = {key: False for key in servers}
        if self._detect_mode() != "NAVIGATION":
            return reloaded
        calls = [
            f"echo '##{server}'; timeout 10 ros2 service call /{server}/load_map nav2_msgs/srv/LoadMap "
            f"\"{{map_url: '{self._to_wsl_path(mask_yaml)}'}}\""
            for server, mask_yaml in servers.values() if mask_yaml.is_file()
        ]
        if not calls:
            return reloaded
        if self._active_navigation_yaml() != self._to_wsl_path(self.maps_dir / f"{safe_name}.yaml"):
            return reloaded
        self._last_map = safe_name
        try:
            result = subprocess.run(
                ["wsl.exe", "-d", self.distro, "--", "bash", "-lc",
                 "source /opt/ros/jazzy/setup.bash; " + "; ".join(calls)],
                capture_output=True, text=True, timeout=30, creationflags=self._creation_flags,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            logger.warning("Không nạp lại được mask vùng: %s", exc)
            return reloaded
        sections = {}
        for chunk in result.stdout.split("##")[1:]:
            name, _, body = chunk.partition("\n")
            sections[name.strip()] = "result=0" in body.replace(" ", "")
        return {key: sections.get(server, False) for key, (server, _) in servers.items()}

    def start_navigation(self, raw_name: str, zones: Optional[list[dict]] = None,
                         pi_ip: Optional[str] = None) -> dict:
        safe_name = self.normalize_map_name(raw_name)
        yaml_path = self.maps_dir / f"{safe_name}.yaml"
        if not yaml_path.is_file():
            raise Ros2RuntimeError(f"Chưa có bản đồ '{safe_name}'. Hãy quét và lưu map trước.")
        if zones is not None:
            self.write_zone_masks(safe_name, zones)

        nav_launch = self._nav_launch
        if nav_launch is not None:
            proc, launching_map, started_at = nav_launch
            if proc.poll() is None and launching_map == safe_name and time.monotonic() - started_at < 20.0:
                return {
                    "status": "STARTING",
                    "mode": "NAVIGATION",
                    "map_name": safe_name,
                    "pid": int(proc.pid),
                    "message": f"Đang khởi động static map '{safe_name}', chờ hệ thống sẵn sàng.",
                }

        env = {"HCROBOT_KEEP_ALIVE": "1"}
        if pi_ip or os.getenv("PI5_IP"):
            env["PI5_IP"] = pi_ip or os.environ["PI5_IP"]
        pid = self._spawn(
            "start_wsl_foxglove.sh",
            "navigation",
            safe_name,
            log_prefix="foxglove-navigation-web",
            env=env,
        )
        if self._launcher is not None:
            self._nav_launch = (self._launcher, safe_name, time.monotonic())
        self._last_mode = "NAVIGATION"
        self._last_map = safe_name
        self._invalidate_status_cache()
        return {
            "status": "STARTING",
            "mode": "NAVIGATION",
            "map_name": safe_name,
            "pid": pid,
            "message": f"Đang nạp static map '{safe_name}' bằng Map Server + AMCL + Nav2.",
        }

    def _detect_mode(self) -> str:
        command = [
            "wsl.exe",
            "-d",
            self.distro,
            "--",
            "bash",
            "-lc",
            "if pgrep -f '[f]rontier_explorer.py' >/dev/null; then echo EXPLORING; "
            "elif pgrep -f '[a]sync_slam_toolbox_node' >/dev/null; then echo MAPPING; "
            "elif pgrep -f '[m]ap_server' >/dev/null && pgrep -f '[a]mcl' >/dev/null; then echo NAVIGATION; "
            "else echo OFFLINE; fi",
        ]
        try:
            result = subprocess.run(
                command,
                capture_output=True,
                text=True,
                timeout=3,
                creationflags=self._creation_flags,
            )
            detected = result.stdout.strip().splitlines()[-1] if result.stdout.strip() else "OFFLINE"
            return detected if detected in {"MAPPING", "EXPLORING", "NAVIGATION"} else "OFFLINE"
        except (OSError, subprocess.TimeoutExpired):
            return "OFFLINE"

    def get_status(self, *, refresh_map: bool = False) -> dict:
        if not refresh_map:
            cached = self._status_cache
            if cached is not None and (time.monotonic() - cached[0]) < STATUS_CACHE_TTL_SEC:
                return copy.deepcopy(cached[1])

        with self._status_lock:
            if not refresh_map:
                cached = self._status_cache
                if cached is not None and (time.monotonic() - cached[0]) < STATUS_CACHE_TTL_SEC:
                    return copy.deepcopy(cached[1])
            payload = self._compute_status(refresh_map=refresh_map)
            self._status_cache = (time.monotonic(), copy.deepcopy(payload))
            return payload

    def _compute_status(self, *, refresh_map: bool = False) -> dict:
        rosbridge_online = self._port_open(settings.ROSBRIDGE_PORT)
        foxglove_online = self._port_open(settings.FOXGLOVE_PORT)
        foxglove_ws_url = f"ws://127.0.0.1:{settings.FOXGLOVE_PORT}"
        mode = self._detect_mode() if rosbridge_online else "OFFLINE"
        if mode != "OFFLINE":
            self._last_mode = mode
        active_map = self._last_map
        if mode == "NAVIGATION" and (refresh_map or active_map is None):
            active_yaml = self._active_navigation_yaml()
            if active_yaml:
                active_map = self._last_map = PurePosixPath(active_yaml).stem
            elif refresh_map:
                active_map = None
        # An active ROS mode can keep running while the visualization bridge
        # reconnects. Vehicle readiness is checked separately by the worker.
        if rosbridge_online and (foxglove_online or mode != "OFFLINE"):
            status = "ONLINE"
        elif rosbridge_online or foxglove_online:
            status = "STARTING"
        else:
            status = "OFFLINE"
        issues = self._collect_runtime_issues() if status != "OFFLINE" else []
        return {
            "status": status,
            "mode": mode,
            "active_map": active_map,
            "rosbridge_online": rosbridge_online,
            "foxglove_online": foxglove_online,
            "rosbridge_url": f"ws://127.0.0.1:{settings.ROSBRIDGE_PORT}",
            "foxglove_ws_url": foxglove_ws_url,
            "foxglove_web_url": "https://app.foxglove.dev/~/view?" + urlencode({
                "ds": "foxglove-websocket", "ds.url": foxglove_ws_url,
            }),
            "issues": issues,
        }

    def _collect_runtime_issues(self) -> list[dict]:
        if self._active_log_paths is not None:
            paths = list(self._active_log_paths)
        elif self.runtime_dir.is_dir():
            recent = sorted(
                self.runtime_dir.glob("*.log"),
                key=lambda p: p.stat().st_mtime,
                reverse=True,
            )[:2]
            paths = recent
        else:
            return []
        return extract_runtime_issues(paths)


ros2_runtime_service = Ros2RuntimeService()
