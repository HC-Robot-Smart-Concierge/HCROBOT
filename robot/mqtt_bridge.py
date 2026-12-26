"""
MQTT (Mosquitto) Bridge trên Raspberry Pi 5 <-> Backend FastAPI.

- LWT (Last Will & Testament): topic retained `hcrobot/{robot_id}/status` (QoS 1)
  để Mosquitto tự động báo offline ngay khi Pi 5 mất điện/mất mạng đột ngột.
- QoS 1: nhận lệnh `cmd/motion` & `cmd/system`, thực thi qua lớp fail-safe `safety`,
  và phản hồi `ack` (QoS 1) để Backend đo RTT và xác nhận đã nhận lệnh.
- QoS 0: đẩy telemetry cảm biến (`telemetry/sensors`) và trạng thái phần cứng + Wi-Fi
  (`telemetry/hardware`) khi đang kết nối broker.
- Chạy song song cùng cảm biến cục bộ và HTTP.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
import uuid
from typing import Any, Callable, Optional

from pi_mqtt import MotionPublisher, create_client, publish_json

logger = logging.getLogger("PiMQTTBridge")


MOTION_MAP = {
    "w": "forward", "forward": "forward", "up": "forward",
    "s": "backward", "backward": "backward", "down": "backward",
    "a": "left", "left": "left",
    "d": "right", "right": "right",
    "wa": "forward_left", "aw": "forward_left", "forward_left": "forward_left", "up_left": "forward_left",
    "wd": "forward_right", "dw": "forward_right", "forward_right": "forward_right", "up_right": "forward_right",
    "sa": "backward_left", "as": "backward_left", "backward_left": "backward_left", "down_left": "backward_left",
    "sd": "backward_right", "ds": "backward_right", "backward_right": "backward_right", "down_right": "backward_right",
    "x": "stop", "stop": "stop", " ": "stop",
}


class PiMQTTBridge(MotionPublisher):
    """Client MQTT chạy trên Raspberry Pi 5 với QoS 1 lệnh, QoS 0 cảm biến và LWT."""

    def __init__(
        self,
        *,
        safety: Any,
        sensor_reader: Any = None,
        hardware_provider: Optional[Callable[[], dict[str, Any]]] = None,
        pose_provider: Optional[Callable[[], Optional[dict[str, Any]]]] = None,
        enabled: bool = True,
        broker_host: str = "",
        broker_port: int = 1883,
        username: Optional[str] = None,
        password: Optional[str] = None,
        robot_id: str = "hc_pi5_01",
        topic_prefix: str = "hcrobot",
        keepalive: int = 10,
        sensor_interval_sec: float = 0.5,
        hardware_interval_sec: float = 2.0,
        trace_log_interval_sec: float = 5.0,
    ) -> None:
        self.safety = safety
        self.sensor_reader = sensor_reader
        self.hardware_provider = hardware_provider
        self.pose_provider = pose_provider
        self.enabled = enabled
        self.broker_host = (broker_host or "").strip()
        self.broker_port = broker_port
        self.username = (username or "").strip() or None
        self.password = password or None
        self.robot_id = (robot_id or "hc_pi5_01").strip()
        self.topic_prefix = (topic_prefix or "hcrobot").strip().strip("/")
        self.keepalive = max(5, keepalive)
        self.sensor_interval_sec = max(0.2, sensor_interval_sec)
        self.hardware_interval_sec = max(0.5, hardware_interval_sec)
        self.trace_log_interval_sec = max(2.0, trace_log_interval_sec)

        self._lock = threading.Lock()
        self._client: Any = None
        self._connected = False
        self._stop_event = threading.Event()
        self._telemetry_thread: Optional[threading.Thread] = None

        # Telemetry trace stats (theo doi gui thanh cong/that bai, loi o dau, thieu gi)
        self._sensor_seq = 0
        self._hw_seq = 0
        self._sensors_sent_ok = 0
        self._sensors_sent_fail = 0
        self._hw_sent_ok = 0
        self._hw_sent_fail = 0
        self._ack_sent_ok = 0
        self._ack_sent_fail = 0
        self._last_error: Optional[str] = None
        self._last_error_stage: Optional[str] = None
        self._last_sensor_missing: list[str] = []
        self._last_hw_missing: list[str] = []
        self._last_pose_preview: Optional[dict[str, Any]] = None
        self._last_battery_pct: Optional[float] = None
        self._last_trace_log_at = 0.0
        self._last_logged_missing_key: Optional[tuple[str, ...]] = None

        from motion_watchdog import MotionWatchdog
        timeout = float(os.getenv("HCROBOT_MQTT_CMD_TIMEOUT", "1.0"))
        self._watchdog = MotionWatchdog(timeout if 0 < timeout <= 5 else 1.0)
        self._motion_lock = threading.RLock()
        self.pi_nav = os.getenv("HCROBOT_PI_NAV") == "1"
        # A brake invalidates even commands already queued by the local controller.
        self.nav_session = uuid.uuid4().hex if self.pi_nav else None
        self._last_motion_ts = 0.0

    def topic(self, suffix: str) -> str:
        return f"{self.topic_prefix}/{self.robot_id}/{suffix.lstrip('/')}"

    @property
    def connected(self) -> bool:
        with self._lock:
            return self._connected

    def start(self) -> bool:
        if not self.enabled:
            logger.info("MQTT bridge trên Pi 5 đang tắt trong cấu hình.")
            return False
        if not self.broker_host:
            logger.info("Chưa cấu hình MQTT broker_host (HCROBOT_MQTT_BROKER); chỉ dùng HTTP và cảm biến cục bộ.")
            return False
        try:
            client_id = f"hcrobot-pi5-{self.robot_id}-{os.getpid()}-{uuid.uuid4().hex[:4]}"
            client = create_client(client_id)
            if self.username:
                client.username_pw_set(self.username, self.password)

            # Đăng ký LWT (Last Will & Testament) trước khi connect:
            # nếu Pi 5 mất điện/mất mạng đột ngột, Mosquitto tự phát offline (retained, QoS 1).
            lwt_payload = json.dumps(
                {
                    "online": False,
                    "robot_id": self.robot_id,
                    "reason": "lwt_disconnect",
                }
            )
            client.will_set(self.topic("status"), payload=lwt_payload, qos=1, retain=True)
            client.reconnect_delay_set(min_delay=1, max_delay=15)
            client.on_connect = self._on_connect
            client.on_disconnect = self._on_disconnect
            client.on_message = self._on_message

            self._stop_event.clear()
            client.connect_async(self.broker_host, self.broker_port, keepalive=self.keepalive)
            client.loop_start()

            with self._lock:
                self._client = client

            self._telemetry_thread = threading.Thread(
                target=self._telemetry_loop,
                name="pi-mqtt-telemetry",
                daemon=True,
            )
            self._telemetry_thread.start()
            threading.Thread(target=self._watch_motion, name="pi-mqtt-watchdog", daemon=True).start()
            logger.info(
                "📡 Pi MQTT Bridge đang kết nối Mosquitto %s:%d (LWT + QoS1 cmd + QoS0 sensors)",
                self.broker_host,
                self.broker_port,
            )
            return True
        except Exception as exc:
            logger.warning("Không khởi động được Pi MQTT Bridge (%s); giữ HTTP và cảm biến cục bộ fallback.", exc)
            return False

    def stop(self) -> None:
        self._stop_event.set()
        with self._motion_lock:
            if self._watchdog.active:
                self._stop_remote_motion()
        with self._lock:
            client = self._client
            was_connected = self._connected
            self._client = None
            self._connected = False
        if client is not None:
            if was_connected:
                try:
                    offline_msg = json.dumps(
                        {
                            "online": False,
                            "robot_id": self.robot_id,
                            "reason": "graceful_shutdown",
                            "ts": round(time.time(), 3),
                        }
                    )
                    client.publish(self.topic("status"), offline_msg, qos=1, retain=True)
                    time.sleep(0.05)
                except Exception:
                    pass
            try:
                client.disconnect()
            except Exception:
                pass
            try:
                client.loop_stop()
            except Exception:
                pass

    def _on_connect(self, client: Any, _userdata: Any, _flags: Any, reason_code: Any, *_extra: Any) -> None:
        rc = getattr(reason_code, "value", reason_code)
        if rc != 0:
            with self._lock:
                self._connected = False
                self._last_error_stage = "pi5_broker_connect"
                self._last_error = f"Mosquitto từ chối kết nối (rc={rc})"
            logger.warning(
                "[MQTT TRACE] ❌ Pi5 -> Mosquitto(%s:%d) THẤT BẠI | lỗi tại: pi5_broker_connect (rc=%s)",
                self.broker_host,
                self.broker_port,
                rc,
            )
            return

        with self._lock:
            self._connected = True
            self._last_error = None
            self._last_error_stage = None

        client.subscribe(
            [
                (self.topic("cmd/motion"), 1),
                (self.topic("cmd/system"), 1),
                *([(self.topic("cmd/nav_motion"), 1)] if self.pi_nav else []),
            ]
        )
        online_msg = json.dumps(
            {
                "online": True,
                "robot_id": self.robot_id,
                "ts": round(time.time(), 3),
            }
        )
        client.publish(self.topic("status"), online_msg, qos=1, retain=True)
        logger.info("✅ Pi 5 đã kết nối Mosquitto %s:%d (published online retained)", self.broker_host, self.broker_port)

    def _on_disconnect(self, _client: Any, _userdata: Any, *args: Any) -> None:
        rc = None
        if args:
            # paho v1: (rc,); paho v2: (disconnect_flags, reason_code, properties)
            raw_rc = args[1] if len(args) >= 2 else args[0]
            rc = getattr(raw_rc, "value", raw_rc)
        with self._lock:
            was_connected = self._connected
            self._connected = False
            if not self._stop_event.is_set():
                self._last_error_stage = "pi5_broker_disconnect"
                self._last_error = f"Mất kết nối Mosquitto (rc={rc})"
        with self._motion_lock:
            if self.pi_nav:
                self.nav_session = uuid.uuid4().hex
            if self._watchdog.active:
                self._stop_remote_motion()
        if was_connected and not self._stop_event.is_set():
            logger.warning(
                "[MQTT TRACE] ⚠️ Pi5 mất kết nối Mosquitto %s:%d (rc=%s) — đang tự kết nối lại...",
                self.broker_host,
                self.broker_port,
                rc,
            )

    def _publish_ack(self, cmd_id: Optional[str], ok: bool, detail: str = "") -> None:
        if not cmd_id:
            return
        with self._lock:
            client = self._client
            connected = self._connected
        if client is None or not connected:
            with self._lock:
                self._ack_sent_fail += 1
                self._last_error_stage = "pi5_publish_ack"
                self._last_error = "Chưa kết nối Mosquitto để trả ACK"
            logger.warning("[MQTT TRACE] ❌ Không gửi được ACK cmd_id=%s: chưa kết nối Mosquitto", cmd_id)
            return
        ack = {
            "cmd_id": cmd_id,
            "ok": ok,
            "detail": detail,
            "ts": round(time.time(), 3),
        }
        try:
            info = client.publish(self.topic("ack"), json.dumps(ack), qos=1, retain=False)
            rc = getattr(info, "rc", 0)
            if rc != 0:
                with self._lock:
                    self._ack_sent_fail += 1
                    self._last_error_stage = "pi5_publish_ack"
                    self._last_error = f"publish ack thất bại (rc={rc})"
                logger.warning("[MQTT TRACE] ❌ Gửi ACK cmd_id=%s thất bại (rc=%s)", cmd_id, rc)
            else:
                with self._lock:
                    self._ack_sent_ok += 1
        except Exception as exc:
            with self._lock:
                self._ack_sent_fail += 1
                self._last_error_stage = "pi5_publish_ack"
                self._last_error = str(exc)
            logger.warning("[MQTT TRACE] ❌ Ngoại lệ khi gửi ACK cmd_id=%s: %s", cmd_id, exc)

    def publish_alert(
        self,
        alert_type: str,
        reason: str,
        *,
        source: str = "pi5_nav",
        pose: Optional[dict[str, Any]] = None,
        details: Optional[dict[str, Any]] = None,
    ) -> bool:
        """Gửi cảnh báo khẩn (ví dụ robot bị kẹt) qua MQTT QoS 1 tới Backend -> Admin."""
        with self._lock:
            client = self._client
            connected = self._connected
        if client is None or not connected:
            logger.warning("[MQTT TRACE] ❌ Không gửi được cảnh báo '%s' qua MQTT: chưa kết nối Mosquitto", alert_type)
            return False

        body: dict[str, Any] = {
            "alert_type": (alert_type or "stuck").strip().lower(),
            "robot_id": self.robot_id,
            "source": source,
            "reason": (reason or "").strip() or "Robot bị kẹt do vật cản.",
            "pose": pose if isinstance(pose, dict) else self._build_pose_snapshot(),
            "details": details if isinstance(details, dict) else {},
            "ts": round(time.time(), 3),
        }
        try:
            info = client.publish(self.topic("alert"), json.dumps(body), qos=1, retain=False)
            rc = getattr(info, "rc", 0)
            if rc != 0:
                logger.warning("[MQTT TRACE] ❌ Gửi cảnh báo '%s' THẤT BẠI (rc=%s)", alert_type, rc)
                return False
            logger.warning("[MQTT TRACE] 🚨 Đã gửi cảnh báo [%s/%s] qua MQTT QoS 1: %s", alert_type, source, body["reason"])
            return True
        except Exception as exc:
            logger.warning("[MQTT TRACE] ❌ Ngoại lệ khi gửi cảnh báo '%s': %s", alert_type, exc)
            return False

    def brake_local(self):
        # Serialize the local interlock with MQTT callbacks and reject queued older moves.
        with self._motion_lock:
            if self.pi_nav:
                self.nav_session = uuid.uuid4().hex
            self._last_motion_ts = max(self._last_motion_ts, time.time())
            self._stop_remote_motion()
            return not self._watchdog.active

    def _stop_remote_motion(self):
        try:
            self.safety.stop()
            self._watchdog.active = False
        except Exception:
            self._watchdog.active = True  # retry on the next watchdog tick
            logger.exception("Motor stop failed")

    def _receive_motion(self, payload, retained, *, nav=False):
        command = str(payload.get("command") or "").strip().lower()
        stop = command in ("stop", "x", "drive:0:0")
        if self.pi_nav:
            if stop and not nav:
                self.nav_session = uuid.uuid4().hex
            elif not stop and (not nav or payload.get("session") != self.nav_session):
                return False, "pi_nav_exclusive"
        try:
            ts = float(payload.get("ts", 0))
        except (TypeError, ValueError, OverflowError):
            ts = 0
        now = time.time()
        if stop:
            # Always allow braking, including when clocks are out of sync.
            self._last_motion_ts = max(self._last_motion_ts, ts if abs(now - ts) <= 1 else now)
            self._stop_remote_motion()
            return not self._watchdog.active, "stop"
        if (self._stop_event.is_set() or retained or ts <= self._last_motion_ts
                or not -0.25 <= now - ts <= self._watchdog.timeout):
            return False, "stale_or_retained_motion"
        self._last_motion_ts = ts
        return self._handle_motion_payload(payload)

    def _handle_motion_payload(self, payload: dict[str, Any]) -> tuple[bool, str]:
        raw_cmd = str(payload.get("command") or "").strip().lower()
        speed_val = payload.get("speed")

        if speed_val is not None:
            try:
                spd = max(20, min(100, int(speed_val)))
                if hasattr(self.safety, "set_speed") and spd != getattr(self.safety, "speed", None):
                    self.safety.set_speed(spd)
            except (TypeError, ValueError):
                pass

        if not raw_cmd:
            return True, "speed_only"

        if raw_cmd.startswith("speed:") or raw_cmd.startswith("speed_"):
            val_str = raw_cmd.replace("speed:", "").replace("speed_", "").strip()
            try:
                spd = max(20, min(100, int(val_str)))
                if hasattr(self.safety, "set_speed"):
                    self.safety.set_speed(spd)
                self._watchdog.on_command(raw_cmd, time.monotonic())
                return True, f"speed:{spd}"
            except ValueError:
                return False, "invalid_speed"

        if raw_cmd.startswith("drive:"):
            parts = raw_cmd.split(":")
            try:
                left_pct = int(float(parts[1]))
                right_pct = int(float(parts[2]))
            except (IndexError, ValueError, OverflowError):
                return False, "invalid_drive"
            self._watchdog.on_command(raw_cmd, time.monotonic())
            if hasattr(self.safety, "drive"):
                if self.safety.drive(left_pct, right_pct) is False:
                    return False, "blocked"
            else:
                return False, "drive_unavailable"
            return True, raw_cmd

        motion = MOTION_MAP.get(raw_cmd)
        if motion is None:
            return False, f"unknown_command:{raw_cmd}"

        self._watchdog.on_command(raw_cmd, time.monotonic())
        if motion == "stop":
            self.safety.stop()
        else:
            if self.safety.command(motion) is False:
                return False, "blocked"

        return True, motion

    def _handle_system_payload(self, payload: dict[str, Any]) -> tuple[bool, str]:
        action = str(payload.get("action") or "").strip().lower()
        if action == "stop":
            with self._motion_lock:
                return self._receive_motion({"command": "stop"}, False)

        if action == "scan_360":
            if self.pi_nav:
                return False, "pi_nav_exclusive"
            try:
                from scripts.lidar_service import slam_core
                slam_core.scan_room_360()
                return True, "scan_360_started"
            except Exception as exc:
                return False, str(exc)

        if action == "connect_lidar":
            try:
                from scripts.lidar_service import slam_core
                ok = slam_core.connect(force=True)
                if ok:
                    slam_core.start_scanning()
                return ok, "lidar_connected" if ok else (slam_core.last_error or "lidar_failed")
            except Exception as exc:
                return False, str(exc)

        return False, f"unknown_action:{action}"

    def _on_message(self, _client: Any, _userdata: Any, msg: Any) -> None:
        try:
            payload = json.loads(msg.payload.decode("utf-8"))
            if not isinstance(payload, dict):
                return
        except Exception:
            return

        cmd_id = payload.get("cmd_id")
        topic = getattr(msg, "topic", "")
        nav = self.pi_nav and topic == self.topic("cmd/nav_motion")
        if nav or topic == self.topic("cmd/motion"):
            with self._motion_lock:
                try:
                    ok, detail = self._receive_motion(payload, getattr(msg, "retain", False), nav=nav)
                except Exception:
                    logger.exception("MQTT motion handler failed")
                    self._stop_remote_motion()
                    ok, detail = False, "motor_error"
            self._publish_ack(cmd_id, ok, detail)
        elif topic == self.topic("cmd/system"):
            if getattr(msg, "retain", False) and payload.get("action") != "stop":
                ok, detail = False, "retained_system_command"
            else:
                ok, detail = self._handle_system_payload(payload)
            self._publish_ack(cmd_id, ok, detail)

    def _build_pose_snapshot(self) -> Optional[dict[str, Any]]:
        if self.pose_provider is not None:
            try:
                provided = self.pose_provider()
                return dict(provided) if isinstance(provided, dict) else None
            except Exception:
                return None
        try:
            from scripts.lidar_service import slam_core
            return {
                "x": round(float(getattr(slam_core, "robot_x", 0.0)), 3),
                "y": round(float(getattr(slam_core, "robot_y", 0.0)), 3),
                "yaw": round(float(getattr(slam_core, "robot_yaw", 0.0)), 1),
                "vx": round(float(getattr(slam_core, "linear_velocity", 0.0)), 3),
                "wz": round(float(getattr(slam_core, "angular_velocity", 0.0)), 3),
                "status": str(getattr(slam_core, "status", "IDLE")),
                "map_mode": str(getattr(slam_core, "map_mode", "MAPPING")),
                "source": "slam_core",
            }
        except Exception:
            return None

    @staticmethod
    def _inspect_sensor_missing(data: dict[str, Any]) -> list[str]:
        missing: list[str] = []
        pose = data.get("pose")
        if not isinstance(pose, dict) or pose.get("x") is None or pose.get("y") is None:
            missing.append("pose")
        sonar = data.get("sonar")
        if not isinstance(sonar, dict):
            missing.append("sonar")
        else:
            for side in ("front", "rear", "left", "right"):
                if sonar.get(side) is None:
                    missing.append(f"sonar.{side}")
        imu = data.get("imu")
        if not isinstance(imu, dict) or not imu.get("available"):
            missing.append("imu")
        encoders = data.get("encoders")
        if not isinstance(encoders, dict) or len(encoders) == 0:
            missing.append("encoders")
        return missing

    @staticmethod
    def _inspect_hardware_missing(hw: Optional[dict[str, Any]]) -> list[str]:
        if not isinstance(hw, dict):
            return ["hardware_snapshot"]
        missing: list[str] = []
        battery = hw.get("battery")
        if not isinstance(battery, dict) or battery.get("percent") is None:
            missing.append("battery")
        power = hw.get("power")
        if not isinstance(power, dict) or not power.get("available", True):
            missing.append("power")
        wifi = hw.get("wifi")
        if not isinstance(wifi, dict) or not wifi.get("connected"):
            missing.append("wifi")
        elif wifi.get("link_speed_mbps") is None:
            missing.append("wifi.speed_mbps")
        lidar = hw.get("lidar")
        if not isinstance(lidar, dict) or not lidar.get("data_live"):
            missing.append("lidar")
        return missing

    def _build_sensor_telemetry(self) -> dict[str, Any]:
        snap = None
        if self.sensor_reader is not None:
            try:
                snap = self.sensor_reader.latest()
            except Exception:
                snap = None

        data: dict[str, Any] = {"ts": round(time.time(), 3), "robot_id": self.robot_id}
        if snap is not None:
            data["sonar"] = dict(snap.distances)
            data["sonar_age_sec"] = round(max(0.0, snap.age_seconds()), 2)
            data["imu"] = {
                "available": snap.mpu_available,
                "yaw_rate_dps": snap.yaw_rate_dps,
            }
            data["encoders"] = snap.encoders
        pose = self._build_pose_snapshot()
        if pose is not None:
            data["pose"] = pose
        if hasattr(self.safety, "status"):
            try:
                data["safety"] = self.safety.status()
                if self.pi_nav and self.broker_host in ("127.0.0.1", "localhost", "::1"):
                    data["safety"]["nav_session"] = self.nav_session
            except Exception:
                pass

        missing = self._inspect_sensor_missing(data)
        with self._lock:
            self._sensor_seq += 1
            self._last_sensor_missing = missing
            self._last_pose_preview = pose
            data["_trace"] = {
                "seq": self._sensor_seq,
                "pi_sent_ok": self._sensors_sent_ok + self._hw_sent_ok,
                "pi_sent_fail": self._sensors_sent_fail + self._hw_sent_fail,
                "pi_missing": missing,
            }
        return data

    def _build_hardware_telemetry(self) -> Optional[dict[str, Any]]:
        hw: Optional[dict[str, Any]] = None
        if self.hardware_provider is not None:
            try:
                hw = self.hardware_provider()
            except Exception as exc:
                with self._lock:
                    self._last_error_stage = "pi5_collect_hardware"
                    self._last_error = str(exc)
                return None
        else:
            try:
                from scripts.lidar_service import get_pi_hardware_status
                hw = get_pi_hardware_status()
            except Exception as exc:
                with self._lock:
                    self._last_error_stage = "pi5_collect_hardware"
                    self._last_error = str(exc)
                return None

        if not isinstance(hw, dict):
            return None

        payload = dict(hw)
        missing = self._inspect_hardware_missing(payload)
        bat = payload.get("battery") if isinstance(payload.get("battery"), dict) else None
        bat_pct = bat.get("percent") if isinstance(bat, dict) else None
        with self._lock:
            self._hw_seq += 1
            self._last_hw_missing = missing
            if isinstance(bat_pct, (int, float)):
                self._last_battery_pct = float(bat_pct)
            payload["_trace"] = {
                "seq": self._hw_seq,
                "pi_sent_ok": self._sensors_sent_ok + self._hw_sent_ok,
                "pi_sent_fail": self._sensors_sent_fail + self._hw_sent_fail,
                "pi_missing": missing,
            }
        return payload

    def _maybe_log_trace(self, now_mono: float, *, force: bool = False) -> None:
        with self._lock:
            connected = self._connected
            s_ok = self._sensors_sent_ok
            s_fail = self._sensors_sent_fail
            h_ok = self._hw_sent_ok
            h_fail = self._hw_sent_fail
            err = self._last_error
            err_stage = self._last_error_stage
            pose = dict(self._last_pose_preview) if isinstance(self._last_pose_preview, dict) else None
            bat = self._last_battery_pct
            combined_missing = list(dict.fromkeys(self._last_sensor_missing + self._last_hw_missing))
            missing_key = tuple(combined_missing)
            missing_changed = self._last_logged_missing_key is not None and missing_key != self._last_logged_missing_key
            if not force and not missing_changed and (now_mono - self._last_trace_log_at) < self.trace_log_interval_sec:
                return
            self._last_trace_log_at = now_mono
            self._last_logged_missing_key = missing_key

        if not connected:
            logger.warning(
                "[MQTT TRACE] ❌ Pi5 -> Mosquitto(%s:%d) CHƯA KẾT NỐI | lỗi tại: %s (%s) | ok=%d fail=%d",
                self.broker_host,
                self.broker_port,
                err_stage or "pi5_broker_connect",
                err or "đang chờ Mosquitto",
                s_ok + h_ok,
                s_fail + h_fail,
            )
            return

        pose_str = (
            f"({pose.get('x', 0):.2f},{pose.get('y', 0):.2f},{pose.get('yaw', 0):.0f}°)"
            if pose is not None
            else "THIẾU"
        )
        bat_str = f"{bat:.0f}%" if bat is not None else "THIẾU"
        missing_str = ", ".join(combined_missing) if combined_missing else "đủ dữ liệu"
        if combined_missing or (s_fail + h_fail) > 0:
            logger.warning(
                "[MQTT TRACE] ⚠️ Pi5 -> Mosquitto(%s:%d) | sensors ok=%d fail=%d | hw ok=%d fail=%d | pose=%s | pin=%s | THIẾU: [%s]",
                self.broker_host,
                self.broker_port,
                s_ok,
                s_fail,
                h_ok,
                h_fail,
                pose_str,
                bat_str,
                missing_str,
            )
        else:
            logger.info(
                "[MQTT TRACE] ✅ Pi5 -> Mosquitto(%s:%d) | sensors ok=%d | hw ok=%d | pose=%s | pin=%s | đủ dữ liệu",
                self.broker_host,
                self.broker_port,
                s_ok,
                h_ok,
                pose_str,
                bat_str,
            )

    def _watch_motion(self):
        # Sensor and hardware providers can block independently of motor control.
        while not self._stop_event.wait(0.05):
            with self._motion_lock:
                if self._watchdog.should_stop(time.monotonic()):
                    logger.warning("MQTT motion timeout, stopping motor")
                    self.brake_local()

    def _telemetry_loop(self) -> None:
        last_sensor_pub = 0.0
        last_hw_pub = 0.0
        while not self._stop_event.is_set():
            now_mono = time.monotonic()

            with self._lock:
                client = self._client
                connected = self._connected

            if client is not None and connected:
                motion = getattr(self.safety, "motion", None)
                if isinstance(motion, str):
                    publish_json(client, self.topic("telemetry/motion"),
                                 {"motion": motion, "ts": time.time()})
                if now_mono - last_sensor_pub >= self.sensor_interval_sec:
                    last_sensor_pub = now_mono
                    try:
                        payload = self._build_sensor_telemetry()
                        info = client.publish(
                            self.topic("telemetry/sensors"),
                            json.dumps(payload),
                            qos=0,
                            retain=False,
                        )
                        rc = getattr(info, "rc", 0)
                        if rc != 0:
                            with self._lock:
                                self._sensors_sent_fail += 1
                                self._last_error_stage = "pi5_publish_sensors"
                                self._last_error = f"publish telemetry/sensors lỗi (rc={rc})"
                            logger.warning(
                                "[MQTT TRACE] ❌ Pi5 gửi telemetry/sensors THẤT BẠI (rc=%s)",
                                rc,
                            )
                        else:
                            with self._lock:
                                self._sensors_sent_ok += 1
                    except Exception as exc:
                        with self._lock:
                            self._sensors_sent_fail += 1
                            self._last_error_stage = "pi5_publish_sensors"
                            self._last_error = str(exc)
                        logger.warning("[MQTT TRACE] ❌ Lỗi gửi telemetry/sensors: %s", exc)

                if now_mono - last_hw_pub >= self.hardware_interval_sec:
                    last_hw_pub = now_mono
                    hw = self._build_hardware_telemetry()
                    if hw is not None:
                        try:
                            info = client.publish(
                                self.topic("telemetry/hardware"),
                                json.dumps(hw),
                                qos=0,
                                retain=False,
                            )
                            rc = getattr(info, "rc", 0)
                            if rc != 0:
                                with self._lock:
                                    self._hw_sent_fail += 1
                                    self._last_error_stage = "pi5_publish_hardware"
                                    self._last_error = f"publish telemetry/hardware lỗi (rc={rc})"
                                logger.warning(
                                    "[MQTT TRACE] ❌ Pi5 gửi telemetry/hardware THẤT BẠI (rc=%s)",
                                    rc,
                                )
                            else:
                                with self._lock:
                                    self._hw_sent_ok += 1
                        except Exception as exc:
                            with self._lock:
                                self._hw_sent_fail += 1
                                self._last_error_stage = "pi5_publish_hardware"
                                self._last_error = str(exc)
                            logger.warning("[MQTT TRACE] ❌ Lỗi gửi telemetry/hardware: %s", exc)

            self._maybe_log_trace(now_mono)
            self._stop_event.wait(0.15)
