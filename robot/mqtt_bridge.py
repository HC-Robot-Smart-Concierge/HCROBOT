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
import queue
import os
from pathlib import Path
import threading
import time
import uuid
from typing import Any, Callable, Optional

from pi_mqtt import MotionPublisher, create_client, publish_json
from pi_wifi_radio import host_radio
from scripts import wifi_adapter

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


def _motion_setting(name, default):
    try:
        return type(default)(os.environ.get(name, default))
    except (ValueError, OverflowError):
        logger.warning("Invalid %s, using %s", name, default)
        return default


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
        local_only: bool = False,
        job_cancelled: Optional[Callable[[], bool]] = None,
        estop_path: Optional[Path] = None,
        controller_path: Optional[Path] = None,
        on_halt: Optional[Callable[[bool], None]] = None,
        eco=None,
    ) -> None:
        self.safety = safety
        self.eco = eco
        self._adapter_requests = queue.Queue(maxsize=2)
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

        from motion_watchdog import MotionLink, MotionWatchdog
        timeout = _motion_setting("HCROBOT_MQTT_CMD_TIMEOUT", 1.0)
        self._watchdog = MotionWatchdog(timeout if 0 < timeout <= 5 else 1.0)
        # A received movement packet must still be useful. This limit does
        # not affect STOP or E-STOP, which are processed before this check.
        max_age = _motion_setting("HCROBOT_MQTT_MAX_MOTION_AGE", 0.50)
        self._max_motion_age = min(max_age if 0 < max_age <= 1.0 else 0.50, self._watchdog.timeout)
        self._remote_resume_after = 0.0
        self._link = MotionLink()
        self._weak_pwm = max(20, min(100, _motion_setting("HCROBOT_MQTT_WEAK_PWM", 35)))
        self._limited_until_stop = False
        self._motion_lock = threading.RLock()
        self.pi_nav = os.getenv("HCROBOT_PI_NAV") == "1"
        # pi_nav is a startup capability (requires all sensor guards). The motor
        # owns the live choice even if the dashboard or ROS process restarts.
        self._route_timeout = None
        self._route_transfer = None
        self.controller_path = controller_path
        self.controller = "pi" if self.pi_nav else "wsl"
        if self.pi_nav and controller_path and controller_path.exists():
            self.controller = controller_path.read_text(encoding="ascii").strip()
            if self.controller not in ("pi", "wsl"):
                raise ValueError("Invalid saved navigation controller")
        self.controller_epoch = uuid.uuid4().hex
        self._external_motion_at = float("-inf")
        self.radio = host_radio(self.pi_nav)
        # A brake invalidates even commands already queued by the local controller.
        self.nav_session = uuid.uuid4().hex if self.pi_nav else None
        self._local_commands = {}
        self._last_motion_ts = 0.0
        self._local_only = local_only
        self._job_cancelled = job_cancelled
        self._estop_path = estop_path
        self._estop_id = uuid.uuid4().hex if estop_path and estop_path.exists() else None
        self._on_halt = on_halt
        self._owner = None
        self._manual_until = 0.0
        self._last_intent = float("-inf")
        self._last_auto = float("-inf")
        self._manual_override = False
        self._stop_failed = False

    def topic(self, suffix: str) -> str:
        return f"{self.topic_prefix}/{self.robot_id}/{suffix.lstrip('/')}"

    @property
    def connected(self) -> bool:
        with self._lock:
            return self._connected

    def start(self) -> bool:
        if self.eco is not None:
            from scripts.lidar_service import pi_power_monitor, bandwidth_limited
            threading.Thread(target=self.eco.watch, name="pi-eco", daemon=True,
                             args=(self._stop_event, pi_power_monitor.get,
                                   lambda: self._link.weak or bandwidth_limited())).start()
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
            if self.radio:
                threading.Thread(target=self.radio.watch, args=(self._stop_event,),
                                 name="wifi-monitor", daemon=True).start()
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
            self._stop_remote_motion()
            if self._on_halt:
                self._on_halt(self.emergency_stopped)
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
                *([(self.topic("cmd/wifi"), 1)] if self.pi_nav and self.radio else []),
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
            if was_connected and not self._stop_event.is_set():
                now = time.time()
                self._link.event("disconnect", time.monotonic(), now)
                self._remote_resume_after = now + 0.25
            if self.pi_nav and not self._watchdog.active:
                self.nav_session = uuid.uuid4().hex
            if self._watchdog.active:
                self.brake_local()
                if self._on_halt:
                    self._on_halt(False)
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
            "robot_id": self.robot_id,
            "ok": ok,
            "detail": detail,
            "estop_id": self._estop_id,
            "emergency_stopped": self.emergency_stopped,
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

    @property
    def emergency_stopped(self):
        return self._estop_id is not None

    def emergency_stop(self):
        """Latch before braking. Ordinary stop, reconnect and new goals cannot release it."""
        with self._motion_lock:
            self._estop_id = uuid.uuid4().hex
            if self.pi_nav:
                self.nav_session = uuid.uuid4().hex
            self._link.event("emergency_stop", time.monotonic(), time.time())
            self._last_intent = time.monotonic()
            self._last_motion_ts = max(self._last_motion_ts, time.time())
            self._stop_remote_motion()
            if self._on_halt:
                self._on_halt(True)
            if self._estop_path:
                try:
                    self._estop_path.touch()
                except OSError:
                    logger.exception("Cannot persist emergency stop")
                    return False
            return not self._stop_failed

    def _reset_emergency_stop(self, payload, now, ts):
        # Only an explicit fresh request for this particular latch may clear it.
        if not self.emergency_stopped or payload.get("estop_id") != self._estop_id:
            return False, "estop_changed"
        if not -0.25 <= now - ts <= 1.0 or self._stop_event.is_set():
            return False, "stale_reset"
        if time.monotonic() - self._last_intent < 1.0:
            return False, "release_controls_first"
        self._stop_remote_motion()
        if self._stop_failed:
            return False, "motor_stop_failed"
        if self._estop_path:
            try:
                self._estop_path.unlink(missing_ok=True)
            except OSError:
                logger.exception("Cannot release persisted emergency stop")
                return False, "estop_storage_error"
        self._estop_id = None
        if self._on_halt:
            self._on_halt(False)
        # Reject pre-reset packets, including publishers up to 250 ms ahead.
        self._last_motion_ts = max(self._last_motion_ts, now + 0.25)
        self._manual_override = False
        self._manual_until = 0.0
        return True, "estop_reset"

    def publish_motion(self, command, speed=None, *, source="pi_manual"):
        """Pi workers wait for local execution, not just Paho's enqueue result."""
        if command in ("stop", "emergency_stop"):
            return super().publish_motion(command, speed, source=source)
        cmd_id = "local-" + uuid.uuid4().hex
        done = threading.Event()
        with self._motion_lock:
            if self.emergency_stopped or self._stop_failed:
                return False
            self._local_commands[cmd_id] = done
        try:
            if not super().publish_motion(command, speed, source=source, cmd_id=cmd_id):
                return False
            done.wait(0.4)
            with self._motion_lock:
                return self._local_commands.get(cmd_id) is True
        finally:
            with self._motion_lock:
                self._local_commands.pop(cmd_id, None)

    def brake_local(self):
        with self._motion_lock:
            if self.pi_nav:
                self.nav_session = uuid.uuid4().hex
            self._last_motion_ts = max(self._last_motion_ts, time.time())
            self._stop_remote_motion()
            return not self._stop_failed

    def _stop_remote_motion(self):
        self._route_timeout = self._route_transfer = None
        # Registered loopback commands predate this brake even on a coarse wall clock.
        for waiter in self._local_commands.values():
            if isinstance(waiter, threading.Event):
                waiter.set()
        self._local_commands.clear()
        try:
            self.safety.stop()
            self._limited_until_stop = False
            self._watchdog.active = False
            self._stop_failed = False
            self._owner = None
        except Exception:
            self._stop_failed = True
            self._watchdog.active = True
            logger.exception("Motor stop failed")

    def local_command(self, command):
        """Serialize the Pi keyboard with remote commands and emergency braking."""
        with self._motion_lock:
            if command == "stop":
                self._manual_override = True
                self._manual_until = time.monotonic() + self._watchdog.timeout
                if self._on_halt:
                    self._on_halt(False)
                return self.brake_local()
            if self.emergency_stopped or self._stop_failed:
                self._last_intent = time.monotonic()
                return False
            if self._on_halt:
                self._on_halt(False)
            self._manual_override = True
            self._manual_until = time.monotonic() + self._watchdog.timeout
            self._watchdog.active = False
            allowed = self.safety.command(command)
            self._owner = "keyboard" if allowed else None
            return allowed

    def local_speed(self, pwm):
        with self._motion_lock:
            if self.emergency_stopped or self._stop_failed or self._owner not in (None, "keyboard"):
                return self.safety.speed
            return self.safety.set_speed(pwm)

    def enforce(self):
        with self._motion_lock:
            if self.emergency_stopped or self._stop_failed:
                if self._stop_failed or self.safety.motion != "stop":
                    self._stop_remote_motion()
                return False
            allowed = self.safety.enforce()
            if not allowed and self.safety.motion == "stop":
                self._owner = None
                self._watchdog.active = False
            return allowed

    def _switch_controller(self, payload, now, stamp):
        # Only the local mission runner can publish to cmd/nav_motion.
        target = payload.get("controller")
        if (not self.pi_nav or self._local_only or target not in ("pi", "wsl")
                or payload.get("robot_id") != self.robot_id
                or payload.get("epoch") != self.controller_epoch
                or payload.get("session") != self.nav_session or not self.nav_session
                or not -0.5 <= now - stamp <= 3):
            return False, "expired"
        mono = time.monotonic()
        if (self.emergency_stopped or self._stop_failed or self._watchdog.active
                or (target == "wsl" and self.radio and self.radio.pause_active)
                or self.safety.motion != "stop" or mono - self._last_intent < 1
                or mono - self._external_motion_at < 1):
            return False, "busy"
        takeover = payload.get("route_timeout")
        if takeover is not None and (target != "pi" or not self._route_timeout
                or self._route_timeout != (takeover, self.nav_session)):
            return False, "timeout_changed"
        if target == self.controller:
            return False, "controller_changed"
        self._stop_remote_motion()
        if self._stop_failed:
            return False, "motor_stop_failed"
        if self.controller_path:
            try:
                self.controller_path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                stage = self.controller_path.with_suffix(".new")
                stage.write_text(target + "\n", encoding="ascii")
                stage.replace(self.controller_path)
            except OSError:
                logger.exception("Cannot persist navigation controller")
                return False, "controller_storage_failed"
        self.controller = target
        self.controller_epoch = uuid.uuid4().hex
        self.nav_session = uuid.uuid4().hex
        self._last_motion_ts = time.time()
        self._remote_resume_after = self._last_motion_ts + 0.25
        if takeover is not None:
            self._route_transfer = (payload["cmd_id"], self.nav_session)
        self._manual_override = target == "wsl"
        self._manual_until = 0.0
        self._last_auto = mono if self._manual_override else float("-inf")
        return True, "controller_" + target

    def _receive_motion(self, payload, retained, *, nav=False):
        command = str(payload.get("command") or "").strip().lower()
        stop = command in ("stop", "x", "drive:0:0")
        try:
            ts = float(payload.get("ts", 0))
        except (TypeError, ValueError, OverflowError):
            ts = 0
        now = time.time()
        if command == "emergency_stop":
            return self.emergency_stop(), "emergency_stop"
        if stop:
            if self.pi_nav and not nav:
                self.nav_session = uuid.uuid4().hex
            if not nav and payload.get("source") not in ("nav2", "slam", "pi_nav"):
                self._manual_override = True
                self._manual_until = time.monotonic() + self._watchdog.timeout
                if self._on_halt:
                    self._on_halt(False)
            self._last_motion_ts = max(self._last_motion_ts, now, ts if abs(now - ts) <= .25 else now)
            self._stop_remote_motion()
            return not self._stop_failed, "stop"
        if self._stop_event.is_set() or retained:
            return False, "stale_or_retained_motion"
        if command == "emergency_status":
            self._link.observe(now - ts, payload.get("ack_rtt_ms"), time.monotonic(),
                               ack_timed_out=payload.get("ack_timed_out"))
            return not self._stop_failed, "emergency_status"
        if command == "reset_emergency_stop":
            return self._reset_emergency_stop(payload, now, ts)

        if command == "set_controller":
            if not nav:
                return False, "wrong_topic"
            return self._switch_controller(payload, now, ts)
        # Only velocity commands require the current onboard session. The
        # emergency latch, its status and its guarded reset must stay available.
        if self.pi_nav and self.controller == "pi":
            if not nav or payload.get("session") != self.nav_session:
                if not nav and -0.25 <= now - ts <= self._max_motion_age:
                    self._external_motion_at = time.monotonic()
                return False, "pi_nav_exclusive"
        elif nav:
            return False, "wsl_exclusive"
        if self._local_only:
            return False, "local_test_only"
        mono = time.monotonic()
        self._route_timeout = None
        self._last_intent = mono
        if self.emergency_stopped or self._stop_failed:
            return False, "emergency_stopped" if self.emergency_stopped else "motor_stop_failed"
        if self._watchdog.should_stop(mono):
            # The callback may win the lock before the next 50 ms watchdog tick.
            self._brake_on_timeout()
            return False, "motion_timeout"
        # Only a unique local command registered since the last brake can share
        # its timestamp. Remote duplicates and pre-brake packets stay rejected.
        cmd_id = payload.get("cmd_id")
        local = isinstance(cmd_id, str) and isinstance(self._local_commands.get(cmd_id), threading.Event)
        if not local and not nav:
            self._link.observe(now - ts, payload.get("ack_rtt_ms"), mono,
                               ack_timed_out=payload.get("ack_timed_out"))
        if (ts < self._last_motion_ts or (ts == self._last_motion_ts and not local)
                or (not local and ts <= self._remote_resume_after)
                or not -0.25 <= now - ts <= self._max_motion_age):
            if not local and ts > 0 and now - ts > self._max_motion_age:
                self._link.event("delayed", mono, now)
            return False, "stale_or_retained_motion"
        source = "pi_nav" if nav else str(payload.get("source") or "legacy")
        if local and source == "pi_nav" and self._job_cancelled and self._job_cancelled():
            return False, "cancelled"
        autonomous = source in ("nav2", "slam", "pi_nav")
        speed_only = command.startswith(("speed:", "speed_"))
        if self._owner == "keyboard" and self.safety.motion != "stop":
            return False, "keyboard_active"
        if autonomous:
            # A continuing Nav2 stream must go quiet before it can regain control.
            gap = mono - self._last_auto
            self._last_auto = mono
            if mono < self._manual_until or (self._manual_override and gap < 1.0):
                return False, "manual_override"
            self._manual_override = False
            if self._owner and self._owner != source:
                return False, "other_controller_active"
        elif speed_only:
            if self._owner and self._owner != source:
                return False, "other_controller_active"
        else:
            if self._owner and self._owner not in ("nav2", "slam", "pi_nav", source):
                return False, "other_controller_active"
            if self._on_halt and self._owner != source:
                self._on_halt(False)
            self._manual_until = mono + self._watchdog.timeout
            self._manual_override = True
        self._last_motion_ts = ts
        # Charge transit time against the command's lifetime using a monotonic deadline.
        issued_at = mono - max(0.0, now - ts)
        # Do not accelerate a held command just because the link recovered.
        # Pi navigation runs locally and is independent of the laptop's Wi-Fi.
        if not nav and not (local and source == "pi_nav") and self._link.weak:
            self._limited_until_stop = True
        limit = self._weak_pwm if self._limited_until_stop else 100
        result = self._handle_motion_payload(payload, issued_at=issued_at, limit=limit)
        if result[0] and not speed_only:
            self._owner = source
        elif result[1] == "blocked":
            self._owner = None
            self._watchdog.active = False
        return result

    def _handle_motion_payload(self, payload: dict[str, Any], *, issued_at: float, limit: int) -> tuple[bool, str]:
        raw_cmd = str(payload.get("command") or "").strip().lower()
        speed_val = payload.get("speed")
        if raw_cmd not in MOTION_MAP and not raw_cmd.startswith(("drive:", "speed:", "speed_")):
            return False, "unknown_command"
        if speed_val is None and raw_cmd in MOTION_MAP and limit < 100:
            current_speed = getattr(self.safety, "speed", None)
            speed_val = current_speed if isinstance(current_speed, (int, float)) else 20
        if speed_val is not None and raw_cmd in MOTION_MAP:
            try:
                spd = max(20, min(limit, int(speed_val)))
                if hasattr(self.safety, "set_speed") and spd != getattr(self.safety, "speed", None):
                    # set_speed can immediately replay the previous direction.
                    if self.safety.motion != "stop":
                        self.safety.stop()
                    self.safety.set_speed(spd)
            except (TypeError, ValueError, OverflowError):
                return False, "invalid_speed"

        if raw_cmd.startswith("speed:") or raw_cmd.startswith("speed_"):
            val_str = raw_cmd.replace("speed:", "").replace("speed_", "").strip()
            try:
                spd = max(20, min(limit, int(val_str)))
                if hasattr(self.safety, "set_speed"):
                    self.safety.set_speed(spd)
                self._watchdog.on_command(raw_cmd, issued_at)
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
            peak = max(abs(left_pct), abs(right_pct))
            if peak > limit:
                # Preserve direction and the ratio of wheel speeds on a curve.
                def scale(value):
                    if not value:
                        return 0
                    magnitude = max(1, round(abs(value) * limit / peak))
                    return magnitude if value > 0 else -magnitude

                left_pct, right_pct = scale(left_pct), scale(right_pct)
            self._watchdog.on_command(raw_cmd, issued_at)
            if hasattr(self.safety, "drive"):
                if self.safety.drive(left_pct, right_pct) is False:
                    return False, "blocked"
            else:
                return False, "drive_unavailable"
            return True, f"drive:{left_pct}:{right_pct}"

        motion = MOTION_MAP.get(raw_cmd)
        if motion is None:
            return False, f"unknown_command:{raw_cmd}"

        self._watchdog.on_command(raw_cmd, issued_at)
        if motion == "stop":
            self.safety.stop()
        else:
            if self.safety.command(motion) is False:
                return False, "blocked"

        return True, motion

    def _handle_system_payload(self, payload: dict[str, Any]) -> tuple[bool, str]:
        action = str(payload.get("action") or "").strip().lower()
        if action == "clock_probe":
            # An ordinary timestamped ACK, independent of the drive and its watchdog.
            return payload.get("robot_id") == self.robot_id, "clock_probe"
        if action == "stop":
            with self._motion_lock:
                return self._receive_motion({"command": "stop"}, False)

        if action == "scan_360":
            if self.pi_nav:
                return False, "pi_nav_exclusive"
            try:
                from scripts.lidar_service import slam_core
                if not slam_core.scan_room_360():
                    return False, "busy_or_emergency_stopped"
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
                    local = isinstance(cmd_id, str) and cmd_id.startswith("local-")
                    if local and not isinstance(self._local_commands.get(cmd_id), threading.Event):
                        ok, detail = False, "expired_local_command"
                    else:
                        ok, detail = self._receive_motion(payload, getattr(msg, "retain", False), nav=nav)
                except Exception:
                    logger.exception("MQTT motion handler failed")
                    self._stop_remote_motion()
                    ok, detail = False, "motor_error"
                pending = self._local_commands.get(cmd_id) if isinstance(cmd_id, str) else None
                if isinstance(pending, threading.Event):
                    self._local_commands[cmd_id] = ok
                    pending.set()
            self._publish_ack(cmd_id, ok, detail)
        elif topic == self.topic("cmd/wifi") and self.pi_nav and self.radio:
            if (getattr(msg, "retain", False) or payload.get("action") != "wifi_radio"
                    or payload.get("robot_id") != self.robot_id or not isinstance(cmd_id, str)
                    or self.broker_host not in ("127.0.0.1", "localhost", "::1")):
                return
            # Serialize acceptance with controller handoff. A delayed pause must
            # never cut the WSL link, but an explicit restore is always allowed.
            with self._motion_lock:
                request = payload.get("payload")
                if self.controller != "pi" and (not isinstance(request, dict) or request.get("seconds") != 0):
                    return self._publish_ack(cmd_id, False, "controller_changed")
                self.radio.submit(payload, lambda ok, detail: self._publish_ack(cmd_id, ok, detail), self._stop_event)
        elif topic == self.topic("cmd/system"):
            if getattr(msg, "retain", False) and payload.get("action") != "stop":
                ok, detail = False, "retained_system_command"
            elif payload.get("action") == "set_wifi_adapter":
                if payload.get("robot_id") != self.robot_id or not isinstance(cmd_id, str) or not cmd_id:
                    return
                try:
                    self._adapter_requests.put_nowait(payload)
                except queue.Full:
                    self._publish_ack(cmd_id, False, "wifi_adapter_busy")
                return
            elif payload.get("action") == "set_eco_mode":
                if (not self.eco or payload.get("robot_id") != self.robot_id
                        or not isinstance(cmd_id, str) or not cmd_id):
                    return self._publish_ack(cmd_id, False, "eco_unavailable")
                return self.eco.submit(payload, lambda ok, detail: self._publish_ack(cmd_id, ok, detail))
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

        data: dict[str, Any] = {"ts": round(time.time(), 3), "robot_id": self.robot_id, "clock_probe": True}
        if self.eco:
            data["eco_active"] = self.eco.active
        if self.pi_nav and self.radio:
            data["wifi_radio"] = self.radio.status()
        with self._motion_lock:
            data["emergency_stopped"] = self.emergency_stopped
            data["motion_source"] = self._owner
            limit = self._weak_pwm if self._link.weak or self._limited_until_stop else None
            data["link"] = self._link.snapshot(time.monotonic(), limit)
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
                if self.eco:
                    data["safety"] = {**data["safety"], "undervoltage_now": self.eco.undervoltage_now}
                if self.pi_nav and self.broker_host in ("127.0.0.1", "localhost", "::1"):
                    with self._motion_lock:
                        for key, proof in (("route_timeout", self._route_timeout),
                                           ("route_transfer", self._route_transfer)):
                            if proof and proof[1] == self.nav_session:
                                data["safety"][key] = proof[0]
                        data["safety"]["controller"] = self.controller
                        data["safety"]["route_standby"] = True
                        data["safety"]["controller_epoch"] = self.controller_epoch
                        data["safety"]["nav_session"] = (
                            None if self.emergency_stopped or self._stop_failed else self.nav_session
                        )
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
        if isinstance(payload.get("wifi"), dict) and isinstance(payload["wifi"].get("adapter"), dict):
            payload["wifi"]["adapter"]["robot_id"] = self.robot_id
        if self.eco:
            payload["eco"] = {**self.eco.status(), "robot_id": self.robot_id}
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

    def _brake_on_timeout(self):
        # Reject packets stamped before this brake, including clock skew of up to 250 ms.
        now = time.time()
        self._last_motion_ts = max(self._last_motion_ts, now)
        self._remote_resume_after = now + 0.25
        previous_session = self.nav_session
        if self.pi_nav:
            self.nav_session = uuid.uuid4().hex
        eligible = self.pi_nav and self.controller == "wsl" and self._owner == "nav2"
        self._link.event("watchdog", time.monotonic(), now)
        self._stop_remote_motion()
        if eligible and not self._stop_failed:
            self._route_timeout = (previous_session, self.nav_session)

    def _watch_motion(self):
        # Sensor and hardware providers can block independently of motor control.
        while not self._stop_event.wait(0.05):
            with self._motion_lock:
                if self._stop_failed:
                    self._stop_remote_motion()
                elif self._watchdog.should_stop(time.monotonic()):
                    self._brake_on_timeout()
                    logger.warning("MQTT motion timeout, stopping motor")

    def _telemetry_intervals(self):
        if self._link.weak and self.controller == "wsl":
            # Keep the heartbeat below the ROS 2 motion freshness window (0.6 s).
            return 0.30, max(self.sensor_interval_sec, 1.0), max(self.hardware_interval_sec, 4.0)
        hardware = max(4.0, self.hardware_interval_sec) if self.eco and self.eco.active else self.hardware_interval_sec
        return 0.15, self.sensor_interval_sec, hardware

    def _telemetry_loop(self) -> None:
        last_sensor_pub = last_hw_pub = last_motion_pub = 0.0
        last_motion = last_state = None
        last_eco = None
        while not self._stop_event.is_set():
            now_mono = time.monotonic()

            with self._lock:
                client = self._client
                connected = self._connected

            if client is not None and connected:
                motion_interval, sensor_interval, hardware_interval = self._telemetry_intervals()
                motion = getattr(self.safety, "motion", None)
                if isinstance(motion, str) and (motion != last_motion or now_mono - last_motion_pub >= motion_interval):
                    publish_json(client, self.topic("telemetry/motion"),
                                 {"motion": motion, "ts": time.time()})
                    last_motion_pub, last_motion = now_mono, motion
                state = (self.emergency_stopped, self._owner, self._link.weak,
                         self.eco.undervoltage_now if self.eco else False)
                if state != last_state or now_mono - last_sensor_pub >= sensor_interval:
                    last_sensor_pub, last_state = now_mono, state
                    try:
                        payload = self._build_sensor_telemetry()
                        info = client.publish(
                            self.topic("telemetry/sensors"),
                            json.dumps(payload, separators=(",", ":")),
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

                try:
                    request = self._adapter_requests.get_nowait()
                except queue.Empty:
                    pass
                else:
                    try:
                        ok, detail = wifi_adapter.save_preference(request)
                    except (OSError, ValueError, TypeError, OverflowError):
                        ok, detail = False, "wifi_adapter_unavailable"
                    self._publish_ack(request["cmd_id"], ok, detail)
                    if ok:
                        last_hw_pub = float("-inf")
                eco = (self.eco.mode, self.eco.active) if self.eco else None
                if eco != last_eco or now_mono - last_hw_pub >= hardware_interval:
                    last_eco = eco
                    last_hw_pub = now_mono
                    hw = self._build_hardware_telemetry()
                    if hw is not None:
                        try:
                            info = client.publish(
                                self.topic("telemetry/hardware"),
                                json.dumps(hw, separators=(",", ":")),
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
