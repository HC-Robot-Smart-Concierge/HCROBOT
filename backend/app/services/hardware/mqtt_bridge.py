"""
MQTT (Mosquitto) Bridge cho Backend FastAPI <-> Raspberry Pi 5.

- QoS 1: gửi lệnh điều khiển (cmd/motion, cmd/system) và nhận ACK từ Pi 5.
- QoS 0: nhận telemetry cảm biến (sonar/imu/encoder/lidar) và snapshot phần cứng/Wi-Fi.
- LWT (Last Will & Testament): lắng nghe topic retained `hcrobot/{robot_id}/status`
  để biết ngay tức thì khi Pi 5 mất kết nối đột ngột.
- Thiết kế non-blocking và fallback an toàn: nếu Mosquitto chưa chạy hoặc chưa cài
  `paho-mqtt`, toàn bộ hệ thống tự động dùng HTTP/UDP cũ mà không ảnh hưởng gì.
"""

from __future__ import annotations

import importlib
import json
import logging
import threading
import time
import uuid
from typing import Any, Optional

logger = logging.getLogger("RobotMQTTBridge")

mqtt: Any = None
try:
    mqtt = importlib.import_module("paho.mqtt.client")
    PAHO_AVAILABLE = True
except ImportError:
    PAHO_AVAILABLE = False


def _create_paho_client(client_id: str) -> Any:
    """Tạo Paho MQTT Client tương thích cả paho-mqtt v1.x và v2.x."""
    if mqtt is None:
        raise RuntimeError("paho-mqtt is not installed")
    callback_api = getattr(mqtt, "CallbackAPIVersion", None)
    if callback_api is not None:
        return mqtt.Client(callback_api.VERSION2, client_id=client_id, clean_session=True)
    return mqtt.Client(client_id=client_id, clean_session=True)


class BackendMQTTBridge:
    """Cầu nối MQTT phía Backend tới Raspberry Pi 5 qua Mosquitto broker."""

    def __init__(
        self,
        *,
        enabled: bool = True,
        broker_host: str = "127.0.0.1",
        broker_port: int = 1883,
        username: Optional[str] = None,
        password: Optional[str] = None,
        robot_id: str = "hc_pi5_01",
        topic_prefix: str = "hcrobot",
        keepalive: int = 10,
    ) -> None:
        self.enabled = enabled
        self.broker_host = (broker_host or "").strip() or "127.0.0.1"
        self.broker_port = broker_port
        self.username = (username or "").strip() or None
        self.password = password or None
        self.robot_id = (robot_id or "hc_pi5_01").strip()
        self.topic_prefix = (topic_prefix or "hcrobot").strip().strip("/")
        self.keepalive = max(5, keepalive)

        self._lock = threading.Lock()
        self._client: Any = None
        self._started = False
        self._broker_connected = False
        self._last_error: Optional[str] = None

        # Trạng thái Pi 5 từ LWT / status retained
        self._robot_online: Optional[bool] = None
        self._robot_status_reason: Optional[str] = None
        self._robot_status_at: float = 0.0

        # Telemetry QoS 0 nhận từ Pi 5
        self._latest_sensors: Optional[dict[str, Any]] = None
        self._latest_sensors_at: float = 0.0
        self._sensor_hz: float = 0.0

        self._latest_hardware: Optional[dict[str, Any]] = None
        self._latest_hardware_at: float = 0.0

        # Theo dõi ACK (QoS 1) và đo RTT lệnh
        self._pending_acks: dict[str, tuple[threading.Event, float]] = {}
        self._ack_results: dict[str, dict[str, Any]] = {}
        self._last_ack_rtt_ms: Optional[float] = None
        self._commands_sent: int = 0
        self._acks_received: int = 0

    def topic(self, suffix: str) -> str:
        return f"{self.topic_prefix}/{self.robot_id}/{suffix.lstrip('/')}"

    def start(self) -> bool:
        """Khởi động MQTT client trên background network thread (non-blocking)."""
        with self._lock:
            if self._started:
                return True
            if not self.enabled:
                self._last_error = "MQTT disabled by configuration"
                return False
            if not PAHO_AVAILABLE:
                self._last_error = "Chưa cài paho-mqtt (pip install paho-mqtt)"
                logger.info("MQTT bridge bỏ qua: chưa cài paho-mqtt (dùng HTTP/UDP fallback).")
                return False

            try:
                client = _create_paho_client(f"hcrobot-backend-{uuid.uuid4().hex[:8]}")
                if self.username:
                    client.username_pw_set(self.username, self.password)
                client.reconnect_delay_set(min_delay=1, max_delay=15)
                client.on_connect = self._on_connect
                client.on_disconnect = self._on_disconnect
                client.on_message = self._on_message

                client.connect_async(self.broker_host, self.broker_port, keepalive=self.keepalive)
                client.loop_start()
                self._client = client
                self._started = True
                self._last_error = None
                logger.info(
                    "MQTT bridge đang kết nối tới Mosquitto %s:%d (prefix=%s/%s)",
                    self.broker_host,
                    self.broker_port,
                    self.topic_prefix,
                    self.robot_id,
                )
                return True
            except Exception as exc:
                self._last_error = str(exc)
                logger.warning("Không khởi động được MQTT bridge (%s); dùng HTTP/UDP fallback.", exc)
                return False

    def stop(self) -> None:
        with self._lock:
            client = self._client
            self._client = None
            self._started = False
            self._broker_connected = False
        if client is not None:
            try:
                client.disconnect()
            except Exception:
                pass
            try:
                client.loop_stop()
            except Exception:
                pass

    # --- Paho callbacks (tương thích cả v1 và v2 bằng *args) ---

    def _on_connect(self, client: Any, _userdata: Any, _flags: Any, reason_code: Any, *_extra: Any) -> None:
        rc = getattr(reason_code, "value", reason_code)
        if rc == 0:
            with self._lock:
                self._broker_connected = True
                self._last_error = None
            client.subscribe(
                [
                    (self.topic("status"), 1),
                    (self.topic("ack"), 1),
                    (self.topic("telemetry/sensors"), 0),
                    (self.topic("telemetry/hardware"), 0),
                ]
            )
            logger.info("MQTT bridge đã kết nối Mosquitto %s:%d", self.broker_host, self.broker_port)
        else:
            with self._lock:
                self._broker_connected = False
                self._last_error = f"Broker rejected connection (rc={rc})"

    def _on_disconnect(self, _client: Any, _userdata: Any, *args: Any) -> None:
        with self._lock:
            self._broker_connected = False
            if args:
                rc = getattr(args[0], "value", args[0])
                if rc not in (0, None):
                    self._last_error = f"Disconnected from broker (rc={rc})"

    def _on_message(self, _client: Any, _userdata: Any, msg: Any) -> None:
        try:
            payload = json.loads(msg.payload.decode("utf-8"))
            if not isinstance(payload, dict):
                return
        except Exception:
            return

        now_mono = time.monotonic()
        topic = getattr(msg, "topic", "")

        if topic == self.topic("status"):
            with self._lock:
                self._robot_online = bool(payload.get("online"))
                self._robot_status_reason = payload.get("reason")
                self._robot_status_at = now_mono
            if self._robot_online is False:
                logger.warning(
                    "MQTT LWT/Status: Pi 5 (%s) chuyển sang OFFLINE (reason=%s)",
                    self.robot_id,
                    self._robot_status_reason or "unknown",
                )
            else:
                logger.info("MQTT Status: Pi 5 (%s) ONLINE", self.robot_id)
            return

        if topic == self.topic("telemetry/sensors"):
            with self._lock:
                if self._latest_sensors_at > 0:
                    dt = now_mono - self._latest_sensors_at
                    if 0.02 <= dt <= 5.0:
                        inst = 1.0 / dt
                        self._sensor_hz = inst if self._sensor_hz <= 0 else (0.7 * self._sensor_hz + 0.3 * inst)
                self._latest_sensors = payload
                self._latest_sensors_at = now_mono
                if self._robot_online is None:
                    self._robot_online = True
            return

        if topic == self.topic("telemetry/hardware"):
            with self._lock:
                self._latest_hardware = payload
                self._latest_hardware_at = now_mono
                if self._robot_online is None:
                    self._robot_online = True
            return

        if topic == self.topic("ack"):
            cmd_id = str(payload.get("cmd_id") or "")
            with self._lock:
                self._acks_received += 1
                pending = self._pending_acks.pop(cmd_id, None) if cmd_id else None
                if pending is not None:
                    ev, sent_mono = pending
                    self._last_ack_rtt_ms = round((now_mono - sent_mono) * 1000.0, 1)
                    self._ack_results[cmd_id] = payload
                    ev.set()

    # --- Public query & command helpers ---

    def is_broker_connected(self) -> bool:
        with self._lock:
            return self._broker_connected and self._client is not None

    def is_robot_online(self) -> bool:
        with self._lock:
            return bool(self._broker_connected and self._client is not None and self._robot_online is True)

    def get_latest_hardware(self, max_age_sec: float = 6.0) -> Optional[dict[str, Any]]:
        with self._lock:
            if not self._broker_connected or self._robot_online is False:
                return None
            if self._latest_hardware is None or self._latest_hardware_at <= 0:
                return None
            if (time.monotonic() - self._latest_hardware_at) > max_age_sec:
                return None
            return dict(self._latest_hardware)

    def get_latest_sensors(self, max_age_sec: float = 3.0) -> Optional[dict[str, Any]]:
        with self._lock:
            if not self._broker_connected or self._robot_online is False:
                return None
            if self._latest_sensors is None or self._latest_sensors_at <= 0:
                return None
            if (time.monotonic() - self._latest_sensors_at) > max_age_sec:
                return None
            return dict(self._latest_sensors)

    def publish_motion_command(
        self,
        command: str,
        speed: Optional[int] = None,
        *,
        wait_ack_sec: float = 0.0,
    ) -> dict[str, Any]:
        """Gửi lệnh chuyển động bằng MQTT QoS 1 tới Pi 5. Trả về ok=False để caller fallback UDP."""
        with self._lock:
            if not (self._broker_connected and self._client is not None and self._robot_online is True):
                return {"ok": False, "reason": "mqtt_not_ready"}
            client = self._client
            cmd_id = uuid.uuid4().hex[:12]
            ev = threading.Event()
            sent_mono = time.monotonic()
            self._pending_acks[cmd_id] = (ev, sent_mono)
            self._commands_sent += 1

        body: dict[str, Any] = {
            "cmd_id": cmd_id,
            "command": command,
            "ts": round(time.time(), 3),
        }
        if speed is not None:
            body["speed"] = max(20, min(100, speed))

        try:
            info = client.publish(self.topic("cmd/motion"), json.dumps(body), qos=1, retain=False)
            if getattr(info, "rc", 0) != 0:
                with self._lock:
                    self._pending_acks.pop(cmd_id, None)
                return {"ok": False, "reason": f"publish_rc_{info.rc}"}
            if wait_ack_sec > 0:
                acked = ev.wait(timeout=wait_ack_sec)
                with self._lock:
                    ack_data = self._ack_results.pop(cmd_id, None)
                    self._pending_acks.pop(cmd_id, None)
                return {"ok": True, "cmd_id": cmd_id, "acked": acked, "ack": ack_data}
            return {"ok": True, "cmd_id": cmd_id}
        except Exception as exc:
            with self._lock:
                self._pending_acks.pop(cmd_id, None)
            return {"ok": False, "reason": str(exc)}

    def publish_system_command(
        self,
        action: str,
        payload: Optional[dict[str, Any]] = None,
        *,
        wait_ack_sec: float = 0.8,
    ) -> dict[str, Any]:
        """Gửi lệnh hệ thống (scan_360, stop, connect_lidar...) bằng MQTT QoS 1."""
        with self._lock:
            if not (self._broker_connected and self._client is not None and self._robot_online is True):
                return {"ok": False, "reason": "mqtt_not_ready"}
            client = self._client
            cmd_id = uuid.uuid4().hex[:12]
            ev = threading.Event()
            sent_mono = time.monotonic()
            self._pending_acks[cmd_id] = (ev, sent_mono)
            self._commands_sent += 1

        body = {
            "cmd_id": cmd_id,
            "action": action,
            "payload": payload or {},
            "ts": round(time.time(), 3),
        }
        try:
            info = client.publish(self.topic("cmd/system"), json.dumps(body), qos=1, retain=False)
            if getattr(info, "rc", 0) != 0:
                with self._lock:
                    self._pending_acks.pop(cmd_id, None)
                return {"ok": False, "reason": f"publish_rc_{info.rc}"}
            if wait_ack_sec > 0:
                acked = ev.wait(timeout=wait_ack_sec)
                with self._lock:
                    ack_data = self._ack_results.pop(cmd_id, None)
                    self._pending_acks.pop(cmd_id, None)
                return {"ok": True, "cmd_id": cmd_id, "acked": acked, "ack": ack_data}
            return {"ok": True, "cmd_id": cmd_id}
        except Exception as exc:
            with self._lock:
                self._pending_acks.pop(cmd_id, None)
            return {"ok": False, "reason": str(exc)}

    def get_status(self) -> dict[str, Any]:
        """Snapshot trạng thái MQTT bridge cho bảng Hardware Connectivity."""
        now_mono = time.monotonic()
        with self._lock:
            hw_age = round(now_mono - self._latest_hardware_at, 2) if self._latest_hardware_at > 0 else None
            sensor_age = round(now_mono - self._latest_sensors_at, 2) if self._latest_sensors_at > 0 else None
            sensor_hz = round(self._sensor_hz, 1) if (sensor_age is not None and sensor_age <= 3.0) else 0.0
            return {
                "enabled": self.enabled,
                "paho_installed": PAHO_AVAILABLE,
                "broker_host": self.broker_host,
                "broker_port": self.broker_port,
                "broker_connected": self._broker_connected,
                "robot_id": self.robot_id,
                "robot_online": self._robot_online,
                "lwt_reason": self._robot_status_reason,
                "last_ack_rtt_ms": self._last_ack_rtt_ms,
                "sensor_hz": sensor_hz,
                "sensor_age_sec": sensor_age,
                "hardware_age_sec": hw_age,
                "commands_sent": self._commands_sent,
                "acks_received": self._acks_received,
                "last_error": self._last_error,
            }


def create_default_mqtt_bridge() -> BackendMQTTBridge:
    from app.core.config import settings

    return BackendMQTTBridge(
        enabled=settings.MQTT_ENABLED,
        broker_host=settings.MQTT_BROKER_HOST,
        broker_port=settings.MQTT_BROKER_PORT,
        username=settings.MQTT_USERNAME,
        password=settings.MQTT_PASSWORD,
        robot_id=settings.MQTT_ROBOT_ID,
        topic_prefix=settings.MQTT_TOPIC_PREFIX,
        keepalive=settings.MQTT_KEEPALIVE,
    )


mqtt_bridge = create_default_mqtt_bridge()
