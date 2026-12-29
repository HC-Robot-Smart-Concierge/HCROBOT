"""MQTT motion publisher and optional Pi safety telemetry subscriber."""

from __future__ import annotations

import importlib
import json
import math
import os
import threading
import time
import uuid
from typing import Any, Optional

CLOCK_PROBE_MAX_RTT_SEC = 0.45
CLOCK_PROBE_MAX_SKEW_SEC = 30.0
CLOCK_PROBE_REFRESH_SEC = 5.0
CLOCK_ANCHOR_TTL_SEC = 15.0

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
        self._stop_id = None
        self._stop_deadline = 0.0
        self._stop_ack_at = 0.0
        self._sent_at = {}
        self._ack_rtt_ms = None
        self._ack_at = 0.0
        self._clock_anchor: Optional[float] = None
        self._clock_synced_at = 0.0
        self._clock_probe_pending: Optional[tuple[str, float]] = None
        self._next_clock_probe_at = 0.0
        self.source = "manual"
        self.on_override = None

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
            if not callable(getattr(_client, "subscribe", None)):
                self._log_warn("MQTT client cannot subscribe. Motor stops will remain unconfirmed.")
                return
            _client.subscribe(self.topic("ack"), qos=1)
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

    def _reset_clock_locked(self) -> None:
        self._clock_anchor = None
        self._clock_synced_at = 0.0
        self._clock_probe_pending = None
        self._next_clock_probe_at = 0.0

    def _update_clock_locked(self, sent_mono: float, now_mono: float, pi_stamp: Any) -> None:
        if not isinstance(pi_stamp, (int, float)) or isinstance(pi_stamp, bool):
            return
        stamp = float(pi_stamp)
        rtt = now_mono - sent_mono
        if not (math.isfinite(stamp) and stamp > 0 and 0.0 <= rtt <= CLOCK_PROBE_MAX_RTT_SEC):
            return
        if abs(stamp - time.time()) > CLOCK_PROBE_MAX_SKEW_SEC:
            return
        # Lower-bound anchor guarantees command timestamps never land in Pi's future
        # and never extend Pi's motion validity window.
        self._clock_anchor = stamp - now_mono - 0.002
        self._clock_synced_at = now_mono

    def _estimated_pi_time_locked(self, now_mono: float, wall_now: float) -> float:
        if (
            self._clock_anchor is not None
            and 0.0 <= now_mono - self._clock_synced_at <= CLOCK_ANCHOR_TTL_SEC
        ):
            return now_mono + self._clock_anchor
        return wall_now

    def _maybe_send_clock_probe(self, sensor_ts: Any, clock_probe_supported: bool) -> None:
        if not clock_probe_supported or self.on_mission:
            return
        if not isinstance(sensor_ts, (int, float)) or not math.isfinite(float(sensor_ts)):
            return
        now_mono = time.monotonic()
        wall_now = time.time()
        probe_id = None
        client = None
        with self._lock:
            if not self._connected or self._client is None or now_mono < self._next_clock_probe_at:
                return
            needs_sync = (
                self._clock_anchor is None
                or now_mono - self._clock_synced_at >= CLOCK_PROBE_REFRESH_SEC
                or abs(float(sensor_ts) - (now_mono + self._clock_anchor)) > CLOCK_PROBE_MAX_RTT_SEC
            )
            if not needs_sync and abs(float(sensor_ts) - wall_now) <= 0.15:
                return
            probe_id = "ros2-clock-" + uuid.uuid4().hex[:16]
            self._clock_probe_pending = (probe_id, now_mono)
            self._next_clock_probe_at = now_mono + 1.0
            client = self._client
        try:
            probe = {"action": "clock_probe", "cmd_id": probe_id, "robot_id": self.robot_id}
            client.publish(self.topic("cmd/system"), json.dumps(probe), qos=0, retain=False)
        except Exception:
            pass

    def _on_message(self, _client, _userdata, msg):
        if msg.retain:
            return
        try:
            data = json.loads(msg.payload)
            if not isinstance(data, dict):
                return
            if msg.topic == self.topic("cmd/mission") and self.on_mission:
                self.on_mission(data)
                return
            if msg.topic == self.topic("ack"):
                now_mono = time.monotonic()
                cmd_id = data.get("cmd_id")
                with self._lock:
                    if (
                        self._clock_probe_pending is not None
                        and cmd_id == self._clock_probe_pending[0]
                    ):
                        _, probe_sent = self._clock_probe_pending
                        self._clock_probe_pending = None
                        if data.get("ok") is True and data.get("robot_id") in (None, self.robot_id):
                            self._update_clock_locked(probe_sent, now_mono, data.get("ts"))
                        return
                    sent = self._sent_at.pop(cmd_id, None)
                    if sent is not None:
                        self._ack_at = now_mono
                        self._ack_rtt_ms = round((self._ack_at - sent) * 1000)
                        if data.get("robot_id") in (None, self.robot_id):
                            self._update_clock_locked(sent, now_mono, data.get("ts"))
                    if self._stop_id and cmd_id == self._stop_id and data.get("ok") is True:
                        self._stop_ack_at = now_mono
                        self._stop_id = None
                return
            if msg.topic == self.topic("vision/persons") and self.on_persons:
                now_mono = time.monotonic()
                with self._lock:
                    ref_now = self._estimated_pi_time_locked(now_mono, time.time())
                if abs(ref_now - float(data["timestamp"])) <= 2.5:
                    self.on_persons(msg.payload)
                return
            if msg.topic in (self.topic("telemetry/motion"), self.topic("telemetry/sensors")):
                pkt_ts = float(data["ts"])
                if msg.topic == self.topic("telemetry/sensors"):
                    self._maybe_send_clock_probe(pkt_ts, data.get("clock_probe") is True)
                now_mono = time.monotonic()
                with self._lock:
                    has_anchor = (
                        self._clock_anchor is not None
                        and 0.0 <= now_mono - self._clock_synced_at <= CLOCK_ANCHOR_TTL_SEC
                    )
                    ref_now = self._estimated_pi_time_locked(now_mono, time.time())
                max_skew = 1.5 if has_anchor else 5.0
                if abs(ref_now - pkt_ts) <= max_skew:
                    if msg.topic == self.topic("telemetry/motion") and self.on_motion:
                        if isinstance(data.get("motion"), str):
                            self.on_motion(data["motion"])
                    elif msg.topic == self.topic("telemetry/sensors") and self.on_status:
                        if self.on_override and (
                            data.get("emergency_stopped")
                            or data.get("motion_source") in ("admin", "pi_manual", "keyboard", "laptop")
                        ):
                            self.on_override()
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
            self._sent_at.clear()
            self._ack_at = 0.
            self._ack_rtt_ms = None
            self._reset_clock_locked()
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

    @property
    def stop_pending(self):
        with self._lock:
            return self._stop_id is not None

    @property
    def stop_ack_at(self):
        """Monotonic receipt time of our last acknowledged brake, zero while unconfirmed."""
        with self._lock:
            return self._stop_ack_at if self._connected and self._stop_id is None else 0.0

    @property
    def stop_retry_due(self):
        with self._lock:
            return bool(self._stop_id and time.monotonic() >= self._stop_deadline)

    def publish_command(
        self,
        command: str,
        speed: Optional[int] = None,
        *,
        qos: int = 1,
    ) -> bool:
        """Publish motion command asynchronously via MQTT. Returns False when unavailable."""
        now_mono = time.monotonic()
        wall_now = time.time()
        with self._lock:
            cmd_ts = self._estimated_pi_time_locked(now_mono, wall_now)
            payload = build_motion_payload(command, speed=speed, ts=cmd_ts)
            payload["source"] = "pi_nav" if self.on_mission else self.source
            # Register before publish so a fast Pi ACK cannot be lost.
            if command == "stop":
                # A delayed ACK for an earlier attempt still confirms this brake.
                if self._stop_id:
                    if now_mono < self._stop_deadline:
                        return False
                    payload["cmd_id"] = self._stop_id
                self._stop_id = payload["cmd_id"]
                self._stop_deadline = now_mono + 0.2
            if not self._connected or self._client is None:
                return False
            client = self._client
            if self.on_mission:
                # The motor discards pre-brake timestamps. Wait for a positive
                # brake ACK before sending the first velocity of the next leg.
                if command != "stop" and (not self.nav_session or self._stop_id):
                    return False
                payload["session"] = self.nav_session
            now = now_mono
            # A fresh outgoing stream can hide loss on the return path. Ignore
            # isolated missing ACKs once a newer command has had a reply.
            if any(sent > self._ack_at and 0.8 <= now - sent <= 3.0 for sent in self._sent_at.values()):
                payload["ack_timed_out"] = True
            elif self._ack_rtt_ms is not None and now - self._ack_at <= 2.0:
                payload["ack_rtt_ms"] = self._ack_rtt_ms
            # Piggyback RTT on existing traffic. Bound memory if all ACKs are lost.
            if len(self._sent_at) >= 32:
                self._sent_at.pop(next(iter(self._sent_at)))
            self._sent_at.setdefault(payload["cmd_id"], now)
        try:
            info = client.publish(
                self.motion_topic,
                json.dumps(payload, separators=(",", ":")),
                qos=qos,
                retain=False,
            )
            if getattr(info, "rc", 0) != 0:
                with self._lock:
                    self._sent_at.pop(payload["cmd_id"], None)
                return False
            with self._lock:
                if command == "stop":
                    self._pending_stop = info
                elif not self.on_mission and not command.startswith("speed:"):
                    self._stop_id = None
            return True
        except Exception:
            with self._lock:
                self._sent_at.pop(payload["cmd_id"], None)
            return False

    def stop_and_wait(self, timeout=0.8) -> bool:
        """Bounded retry for a CLI or shutdown, outside the Paho network thread."""
        self.publish_command("stop")
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            with self._lock:
                if not self._stop_id:
                    return True
            if self.stop_retry_due:
                self.publish_command("stop")
            time.sleep(0.02)
        with self._lock:
            return not self._stop_id

    def close(self) -> None:
        with self._lock:
            client = self._client
            self._client = None
            self._connected = False
            self._started = False
            self._reset_clock_locked()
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
        if not bridge.stop_and_wait():
            raise SystemExit(1)
    finally:
        bridge.close()
