"""
MQTT (Mosquitto) Bridge trên Raspberry Pi 5 <-> Backend FastAPI.

- LWT (Last Will & Testament): topic retained `hcrobot/{robot_id}/status` (QoS 1)
  để Mosquitto tự động báo offline ngay khi Pi 5 mất điện/mất mạng đột ngột.
- QoS 1: nhận lệnh `cmd/motion` & `cmd/system`, thực thi qua lớp fail-safe `safety`,
  và phản hồi `ack` (QoS 1) để Backend đo RTT và xác nhận đã nhận lệnh.
- QoS 0: đẩy telemetry cảm biến (`telemetry/sensors`) và trạng thái phần cứng + Wi-Fi
  (`telemetry/hardware`) khi đang kết nối broker.
- Chạy song song cùng UDP 9999 và HTTP 8000 (không tắt bất kỳ fallback cũ nào).
"""

from __future__ import annotations

import importlib
import json
import logging
import os
import threading
import time
from typing import Any, Callable, Optional

logger = logging.getLogger("PiMQTTBridge")

mqtt: Any = None
try:
    mqtt = importlib.import_module("paho.mqtt.client")
    PAHO_AVAILABLE = True
except ImportError:
    PAHO_AVAILABLE = False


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


def _create_paho_client(client_id: str) -> Any:
    if mqtt is None:
        raise RuntimeError("paho-mqtt is not installed")
    callback_api = getattr(mqtt, "CallbackAPIVersion", None)
    if callback_api is not None:
        return mqtt.Client(callback_api.VERSION2, client_id=client_id, clean_session=True)
    return mqtt.Client(client_id=client_id, clean_session=True)


class PiMQTTBridge:
    """Client MQTT chạy trên Raspberry Pi 5 với QoS 1 lệnh, QoS 0 cảm biến và LWT."""

    def __init__(
        self,
        *,
        safety: Any,
        sensor_reader: Any = None,
        on_motion: Optional[Callable[[str], None]] = None,
        hardware_provider: Optional[Callable[[], dict[str, Any]]] = None,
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
    ) -> None:
        self.safety = safety
        self.sensor_reader = sensor_reader
        self.on_motion = on_motion
        self.hardware_provider = hardware_provider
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

        self._lock = threading.Lock()
        self._client: Any = None
        self._connected = False
        self._stop_event = threading.Event()
        self._telemetry_thread: Optional[threading.Thread] = None

        from udp_command_watchdog import UdpCommandWatchdog
        self._watchdog = UdpCommandWatchdog(float(os.getenv("HCROBOT_UDP_CMD_TIMEOUT", "1.0")))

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
            logger.info("Chưa cấu hình MQTT broker_host (HCROBOT_MQTT_BROKER); chỉ dùng HTTP/UDP.")
            return False
        if not PAHO_AVAILABLE:
            logger.info("Chưa cài paho-mqtt trên Pi 5 (sudo apt install python3-paho-mqtt); chỉ dùng HTTP/UDP.")
            return False

        try:
            client = _create_paho_client(f"hcrobot-pi5-{self.robot_id}")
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

            client.connect_async(self.broker_host, self.broker_port, keepalive=self.keepalive)
            client.loop_start()

            with self._lock:
                self._client = client

            self._stop_event.clear()
            self._telemetry_thread = threading.Thread(
                target=self._telemetry_and_watchdog_loop,
                name="pi-mqtt-telemetry",
                daemon=True,
            )
            self._telemetry_thread.start()
            logger.info(
                "📡 Pi MQTT Bridge đang kết nối Mosquitto %s:%d (LWT + QoS1 cmd + QoS0 sensors)",
                self.broker_host,
                self.broker_port,
            )
            return True
        except Exception as exc:
            logger.warning("Không khởi động được Pi MQTT Bridge (%s); giữ HTTP/UDP fallback.", exc)
            return False

    def stop(self) -> None:
        self._stop_event.set()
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
            return

        with self._lock:
            self._connected = True

        client.subscribe(
            [
                (self.topic("cmd/motion"), 1),
                (self.topic("cmd/system"), 1),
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

    def _on_disconnect(self, _client: Any, _userdata: Any, *_args: Any) -> None:
        with self._lock:
            self._connected = False

    def _publish_ack(self, cmd_id: Optional[str], ok: bool, detail: str = "") -> None:
        if not cmd_id:
            return
        with self._lock:
            client = self._client
            connected = self._connected
        if client is None or not connected:
            return
        ack = {
            "cmd_id": cmd_id,
            "ok": ok,
            "detail": detail,
            "ts": round(time.time(), 3),
        }
        try:
            client.publish(self.topic("ack"), json.dumps(ack), qos=1, retain=False)
        except Exception:
            pass

    def _handle_motion_payload(self, payload: dict[str, Any]) -> tuple[bool, str]:
        raw_cmd = str(payload.get("command") or "").strip().lower()
        speed_val = payload.get("speed")

        if speed_val is not None:
            try:
                spd = max(20, min(100, int(speed_val)))
                if hasattr(self.safety, "set_speed"):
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
            except (IndexError, ValueError):
                return False, "invalid_drive"
            self._watchdog.on_command(raw_cmd, time.monotonic())
            if hasattr(self.safety, "drive"):
                self.safety.drive(left_pct, right_pct)
            return True, raw_cmd

        motion = MOTION_MAP.get(raw_cmd)
        if motion is None:
            return False, f"unknown_command:{raw_cmd}"

        self._watchdog.on_command(raw_cmd, time.monotonic())
        if motion == "stop":
            self.safety.stop()
        else:
            self.safety.command(motion)

        if self.on_motion is not None:
            try:
                self.on_motion(motion)
            except Exception:
                pass
        return True, motion

    def _handle_system_payload(self, payload: dict[str, Any]) -> tuple[bool, str]:
        action = str(payload.get("action") or "").strip().lower()
        if action == "stop":
            self.safety.stop()
            return True, "stopped"

        if action == "scan_360":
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
        if topic == self.topic("cmd/motion"):
            ok, detail = self._handle_motion_payload(payload)
            self._publish_ack(cmd_id, ok, detail)
        elif topic == self.topic("cmd/system"):
            ok, detail = self._handle_system_payload(payload)
            self._publish_ack(cmd_id, ok, detail)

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
        if hasattr(self.safety, "status"):
            try:
                data["safety"] = self.safety.status()
            except Exception:
                pass
        return data

    def _build_hardware_telemetry(self) -> Optional[dict[str, Any]]:
        if self.hardware_provider is not None:
            try:
                return self.hardware_provider()
            except Exception:
                return None
        try:
            from scripts.lidar_service import get_pi_hardware_status
            return get_pi_hardware_status()
        except Exception:
            return None

    def _telemetry_and_watchdog_loop(self) -> None:
        last_sensor_pub = 0.0
        last_hw_pub = 0.0
        while not self._stop_event.is_set():
            now_mono = time.monotonic()

            # Watchdog an toàn cho lệnh MQTT motion: mất lệnh > 1.0s khi đang chạy -> tự dừng motor
            if self._watchdog.should_stop(now_mono):
                logger.warning("MQTT watchdog: mất lệnh điều khiển > %.1fs -> DỪNG ĐỘNG CƠ", self._watchdog.timeout)
                try:
                    self.safety.stop()
                except Exception:
                    pass

            with self._lock:
                client = self._client
                connected = self._connected

            if client is not None and connected:
                if now_mono - last_sensor_pub >= self.sensor_interval_sec:
                    last_sensor_pub = now_mono
                    try:
                        client.publish(
                            self.topic("telemetry/sensors"),
                            json.dumps(self._build_sensor_telemetry()),
                            qos=0,
                            retain=False,
                        )
                    except Exception:
                        pass

                if now_mono - last_hw_pub >= self.hardware_interval_sec:
                    last_hw_pub = now_mono
                    hw = self._build_hardware_telemetry()
                    if hw is not None:
                        try:
                            client.publish(
                                self.topic("telemetry/hardware"),
                                json.dumps(hw),
                                qos=0,
                                retain=False,
                            )
                        except Exception:
                            pass

            self._stop_event.wait(0.15)
