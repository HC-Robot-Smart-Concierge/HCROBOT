"""MQTT motion publisher and optional Pi safety telemetry subscriber."""

from __future__ import annotations

import importlib
import json
import os
import threading
import time
import uuid
from typing import Any, Optional

mqtt: Any = None
try:
    mqtt = importlib.import_module("paho.mqtt.client")
    PAHO_AVAILABLE = True
except ImportError:
    PAHO_AVAILABLE = False


def _env_truthy(value: Optional[str], default: bool = True) -> bool:
    if value is None or not str(value).strip():
        return default
    return str(value).strip().lower() in ("1", "true", "yes", "on")


def _create_paho_client(client_id: str) -> Any:
    if mqtt is None:
        raise RuntimeError("paho-mqtt is not installed")
    callback_api = getattr(mqtt, "CallbackAPIVersion", None)
    if callback_api is not None:
        return mqtt.Client(callback_api.VERSION2, client_id=client_id, clean_session=True)
    return mqtt.Client(client_id=client_id, clean_session=True)


def build_motion_payload(
    command: str,
    speed: Optional[int] = None,
    *,
    cmd_id: Optional[str] = None,
    ts: Optional[float] = None,
) -> dict[str, Any]:
    """Build JSON payload matching PiMQTTBridge._handle_motion_payload on Pi 5."""
    payload: dict[str, Any] = {
        "cmd_id": cmd_id or uuid.uuid4().hex[:10],
        "command": str(command).strip().lower(),
        "ts": time.time() if ts is None else float(ts),
    }
    if speed is not None:
        payload["speed"] = max(20, min(100, int(speed)))
    return payload


class Ros2MqttMotionClient:
    """Asynchronous MQTT client publishing autonomous motion commands to Pi 5."""

    def __init__(
        self,
        *,
        broker_host: str,
        broker_port: int = 1883,
        topic_prefix: str = "hcrobot",
        robot_id: str = "hc_pi5_01",
        username: Optional[str] = None,
        password: Optional[str] = None,
        enabled: bool = True,
        keepalive: int = 15,
        logger: Any = None,
    ) -> None:
        self.broker_host = (broker_host or "").strip()
        self.broker_port = int(broker_port)
        self.topic_prefix = (topic_prefix or "hcrobot").strip().strip("/")
        self.robot_id = (robot_id or "hc_pi5_01").strip()
        self.username = (username or "").strip() or None
        self.password = password or None
        self.enabled = bool(enabled)
        self.keepalive = max(5, int(keepalive))
        self._logger = logger
        self.on_status = None
        self.on_motion = None
        self.on_persons = None
        self.on_mission = None
        self.nav_session = None

        self._lock = threading.Lock()
        self._client: Any = None
        self._connected = False
        self._started = False
        self._pending_stop = None

    @classmethod
    def from_env(cls, *, default_host: str, logger: Any = None) -> "Ros2MqttMotionClient":
        enabled = _env_truthy(
            os.getenv("HCROBOT_ROS2_MQTT_CMD", os.getenv("MQTT_ENABLED")),
            default=True,
        )
        broker_host = (os.getenv("MQTT_BROKER_HOST") or default_host or "100.93.152.7").strip()
        try:
            broker_port = int(os.getenv("MQTT_BROKER_PORT", "1883"))
        except ValueError:
            broker_port = 1883
        return cls(
            broker_host=broker_host,
            broker_port=broker_port,
            topic_prefix=os.getenv("MQTT_TOPIC_PREFIX", "hcrobot"),
            robot_id=os.getenv("MQTT_ROBOT_ID", "hc_pi5_01"),
            username=os.getenv("MQTT_USERNAME"),
            password=os.getenv("MQTT_PASSWORD"),
            enabled=enabled,
            logger=logger,
        )

    def topic(self, suffix):
        return f"{self.topic_prefix}/{self.robot_id}/{suffix}"

    @property
    def motion_topic(self) -> str:
        return self.topic("cmd/nav_motion" if self.on_mission else "cmd/motion")

    @property
    def connected(self) -> bool:
        with self._lock:
            return self._connected and self._client is not None

    def _log_info(self, msg: str) -> None:
        if self._logger is not None and hasattr(self._logger, "info"):
            self._logger.info(msg)

    def _log_warn(self, msg: str) -> None:
        if self._logger is not None and hasattr(self._logger, "warn"):
            self._logger.warn(msg)

    def _on_connect(self, _client: Any, _userdata: Any, *args: Any) -> None:
        # paho v1: (flags, rc); paho v2: (flags, reason_code, properties)
        raw_rc = args[1] if len(args) >= 2 else (args[0] if args else 0)
        rc = getattr(raw_rc, "value", raw_rc)
        ok = rc == 0
        with self._lock:
            self._connected = ok
        if ok:
            if self.on_mission:
                _client.subscribe(self.topic("cmd/mission"), qos=1)
            for suffix, callback in (("telemetry/sensors", self.on_status),
                                     ("telemetry/motion", self.on_motion),
                                     ("vision/persons", self.on_persons)):
                if callback:
                    _client.subscribe(self.topic(suffix), qos=0)
            self._log_info(
                f"MQTT ROS2 cmd/motion connected to {self.broker_host}:{self.broker_port} ({self.motion_topic})"
            )
        else:
            self._log_warn(
                f"MQTT ROS2 broker {self.broker_host}:{self.broker_port} rejected connection (rc={rc})"
            )

    def request_vision(self):
        """A short lease keeps inference idle when no ROS workflow needs it."""
        with self._lock:
            client = self._client if self._connected else None
        if client is not None and self.on_persons:
            client.publish(self.topic("vision/request"), json.dumps({"ts": time.time()}),
                           qos=0, retain=False)

    def _on_message(self, _client, _userdata, msg):
        if msg.retain:
            return
        try:
            data = json.loads(msg.payload)
            if not isinstance(data, dict):
                return
            if msg.topic == self.topic("cmd/mission") and self.on_mission:
                self.on_mission(data)
            elif msg.topic == self.topic("vision/persons") and self.on_persons:
                if abs(time.time() - float(data["timestamp"])) <= 2:
                    self.on_persons(msg.payload)
            elif abs(time.time() - float(data["ts"])) <= 1:
                if msg.topic == self.topic("telemetry/motion") and self.on_motion:
                    if isinstance(data.get("motion"), str):
                        self.on_motion(data["motion"])
                elif msg.topic == self.topic("telemetry/sensors") and self.on_status:
                    if isinstance(data.get("safety"), dict):
                        self.on_status(json.dumps({**data["safety"], "type": "pi_status"}))
        except (ValueError, KeyError, TypeError, OverflowError):
            return
        except Exception as exc:
            self._log_warn(f"MQTT callback failed: {exc}")

    def _on_disconnect(self, _client: Any, _userdata: Any, *_args: Any) -> None:
        with self._lock:
            was_connected = self._connected
            self._connected = False
        if was_connected:
            self._log_warn(
                f"MQTT ROS2 disconnected from {self.broker_host}:{self.broker_port}"
            )

    def start(self) -> bool:
        if not self.enabled or not self.broker_host or not PAHO_AVAILABLE:
            return False
        with self._lock:
            if self._started:
                return True
            try:
                client_id = f"hcrobot-ros2-{self.robot_id}-{os.getpid()}-{uuid.uuid4().hex[:4]}"
                client = _create_paho_client(client_id)
                if self.username:
                    client.username_pw_set(self.username, self.password)
                client.on_connect = self._on_connect
                client.on_message = self._on_message
                client.on_disconnect = self._on_disconnect
                client.reconnect_delay_set(min_delay=1, max_delay=5)
                client.connect_async(self.broker_host, self.broker_port, keepalive=self.keepalive)
                client.loop_start()
                self._client = client
                self._started = True
                return True
            except Exception as exc:
                self._log_warn(f"MQTT ROS2 init failed ({exc})")
                self._client = None
                self._connected = False
                return False

    def publish_event(self, suffix, data):
        with self._lock:
            client = self._client if self._connected else None
        if client is not None:
            client.publish(self.topic(suffix), json.dumps(data), qos=1, retain=False)

    def publish_command(
        self,
        command: str,
        speed: Optional[int] = None,
        *,
        qos: int = 1,
    ) -> bool:
        """Publish motion command asynchronously via MQTT. Returns False when unavailable."""
        with self._lock:
            if not self._connected or self._client is None:
                return False
            client = self._client
        payload = build_motion_payload(command, speed=speed)
        if self.on_mission:
            if command != "stop" and not self.nav_session:
                return False
            payload["session"] = self.nav_session
        try:
            info = client.publish(
                self.motion_topic,
                json.dumps(payload, separators=(",", ":")),
                qos=qos,
                retain=False,
            )
            if command == "stop" and getattr(info, "rc", 0) == 0:
                self._pending_stop = info
            return getattr(info, "rc", 0) == 0
        except Exception:
            return False

    def close(self) -> None:
        with self._lock:
            client = self._client
            self._client = None
            self._connected = False
            self._started = False
        if client is not None:
            try:
                if self._pending_stop is not None:
                    self._pending_stop.wait_for_publish(timeout=0.5)
            except (RuntimeError, ValueError):
                pass
            try:
                client.loop_stop()
            except Exception:
                pass
            try:
                client.disconnect()
            except Exception:
                pass


if __name__ == "__main__":
    # Best-effort shutdown command used by both WSL launchers.
    bridge = Ros2MqttMotionClient.from_env(default_host=os.getenv("PI5_IP", "100.93.152.7"))
    if not bridge.start():
        raise SystemExit(1)
    try:
        deadline = time.monotonic() + 1.5
        while not bridge.connected and time.monotonic() < deadline:
            time.sleep(0.02)
        if not bridge.publish_command("stop"):
            raise SystemExit(1)
    finally:
        bridge.close()
