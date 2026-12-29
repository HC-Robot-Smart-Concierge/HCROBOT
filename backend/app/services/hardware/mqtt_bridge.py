"""
MQTT (Mosquitto) Bridge cho Backend FastAPI <-> Raspberry Pi 5.

- QoS 1: gửi lệnh điều khiển (cmd/motion, cmd/system) và nhận ACK từ Pi 5.
- QoS 0: nhận telemetry cảm biến (sonar/imu/encoder/lidar) và snapshot phần cứng/Wi-Fi.
- LWT (Last Will & Testament): lắng nghe topic retained `hcrobot/{robot_id}/status`
  để biết ngay tức thì khi Pi 5 mất kết nối đột ngột.
- Điều khiển từ xa yêu cầu MQTT. HTTP vẫn phục vụ các API độc lập.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from datetime import datetime
import importlib
import json
import logging
import threading
import time
import uuid
from typing import Any, Callable, Optional

from .command_clock import CommandClock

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


@dataclass
class _RobotMQTTState:
    """Trạng thái MQTT độc lập cho từng robot (theo robot_id)."""

    robot_id: str
    clock: CommandClock = field(default_factory=CommandClock)
    online: Optional[bool] = None
    status_reason: Optional[str] = None
    status_at: float = 0.0

    latest_sensors: Optional[dict[str, Any]] = None
    latest_sensors_at: float = 0.0
    mission_status: Optional[dict[str, Any]] = None
    mission_at: float = 0.0
    sensor_hz: float = 0.0
    sensors_received: int = 0

    latest_hardware: Optional[dict[str, Any]] = None
    latest_hardware_at: float = 0.0
    hardware_received: int = 0

    last_ack_rtt_ms: Optional[float] = None
    last_ack_at: float = 0.0
    ack_timeouts: int = 0
    last_ack_timeout_at: float = 0.0
    commands_sent: int = 0
    commands_failed: int = 0
    acks_received: int = 0
    fallback_used: int = 0

    last_sensor_trace_at: float = 0.0
    last_hw_trace_at: float = 0.0
    last_sensor_missing_sig: Optional[tuple[str, ...]] = None
    last_hw_missing_sig: Optional[tuple[str, ...]] = None
    last_pi_sent_ok: Optional[int] = None
    last_pi_sent_fail: Optional[int] = None
    last_error_source: Optional[str] = None
    last_error_stage: Optional[str] = None
    latest_alert: Optional[dict[str, Any]] = None
    last_route_obstacle: Optional[str] = None

    def ack_timed_out(self, now: float) -> bool:
        return self.last_ack_timeout_at > self.last_ack_at and now - self.last_ack_timeout_at <= 15


class BackendMQTTBridge:
    """Cầu nối MQTT đa robot phía Backend tới các Raspberry Pi 5 qua Mosquitto broker."""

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
        self._last_error_source: Optional[str] = None
        self._last_error_stage: Optional[str] = None

        # Trạng thái riêng theo từng robot_id (hỗ trợ đồng thời nhiều Pi 5)
        self._robots: dict[str, _RobotMQTTState] = {
            self.robot_id: _RobotMQTTState(robot_id=self.robot_id)
        }

        # Theo dõi ACK (QoS 1): cmd_id -> (Event, sent_monotonic, robot_id)
        self._pending_acks: dict[str, tuple[threading.Event, float, str]] = {}
        self._ack_results: dict[str, dict[str, Any]] = {}

        # Trace log & chẩn đoán dữ liệu (ring buffer 120 sự kiện gần nhất cho toàn đội robot)
        self._trace_events: deque[dict[str, Any]] = deque(maxlen=120)
        self._alert_callback: Optional[Callable[[dict[str, Any]], None]] = None

    def _resolve_robot_id(self, robot_id: Optional[str] = None) -> str:
        rid = (robot_id or "").strip()
        if not rid:
            return self.robot_id
        direct = self._robots.get(rid)
        # On reconnect, a previously seen MQTT ID must wait for its own Pi.
        # It must not become a fleet alias for the first Pi to come online.
        if direct is not None and (direct.online is not None or direct.status_at
                                   or direct.latest_sensors is not None or direct.latest_hardware is not None):
            return rid
        # Alias mã fleet DB (vd: "RC-001") sang MQTT robot_id mặc định ("hc_pi5_01")
        # nếu mã gọi lên chưa từng xuất hiện trên Mosquitto nhưng Pi 5 mặc định đang online.
        default_state = self._robots.get(self.robot_id)
        if default_state is not None and default_state.online is True:
            return self.robot_id
        online_ids = [key for key, st in self._robots.items() if st.online is True]
        if len(online_ids) == 1:
            return online_ids[0]
        return rid

    def _get_state_locked(self, robot_id: Optional[str] = None, *, create: bool = True) -> _RobotMQTTState:
        rid = ((robot_id or "").strip() or self.robot_id) if create else self._resolve_robot_id(robot_id)
        state = self._robots.get(rid)
        if state is None:
            if not create:
                return _RobotMQTTState(robot_id=rid)
            state = _RobotMQTTState(robot_id=rid)
            self._robots[rid] = state
        return state

    def _parse_topic(self, topic: str) -> Optional[tuple[str, str]]:
        """Tách (robot_id, suffix) từ topic dạng `{prefix}/{robot_id}/{suffix}`."""
        prefix_slash = f"{self.topic_prefix}/"
        if not topic or not topic.startswith(prefix_slash):
            return None
        rest = topic[len(prefix_slash):]
        if "/" not in rest:
            return None
        rid, suffix = rest.split("/", 1)
        rid = rid.strip()
        suffix = suffix.strip("/")
        if not rid or not suffix:
            return None
        return rid, suffix

    def set_alert_callback(self, callback: Optional[Callable[[dict[str, Any]], None]]) -> None:
        """Đăng ký callback xử lý khi Pi 5 gửi cảnh báo (ví dụ robot bị kẹt) trên topic alert."""
        with self._lock:
            self._alert_callback = callback

    def _record_event_locked(
        self,
        *,
        stage: str,
        direction: str,
        status: str,
        channel: str,
        summary: str,
        detail: str = "",
        error_source: Optional[str] = None,
        missing_fields: Optional[list[str]] = None,
        robot_id: Optional[str] = None,
    ) -> None:
        """Ghi 1 dòng trace sự kiện vào ring buffer (phải gọi khi đang giữ self._lock)."""
        now_wall = time.time()
        self._trace_events.appendleft(
            {
                "id": uuid.uuid4().hex[:8],
                "ts": round(now_wall, 3),
                "time_str": datetime.fromtimestamp(now_wall).strftime("%H:%M:%S"),
                "robot_id": robot_id,
                "stage": stage,
                "direction": direction,
                "status": status,
                "channel": channel,
                "summary": summary,
                "detail": detail,
                "error_source": error_source,
                "missing_fields": list(missing_fields) if missing_fields else [],
            }
        )

    def clear_trace_events(self, robot_id: Optional[str] = None) -> None:
        with self._lock:
            if robot_id is None:
                self._trace_events.clear()
            else:
                rid = self._resolve_robot_id(robot_id)
                self._trace_events = deque(
                    (ev for ev in self._trace_events if ev.get("robot_id") != rid),
                    maxlen=self._trace_events.maxlen,
                )

    def record_fallback(
        self,
        *,
        action: str,
        transport: str,
        ok: bool,
        reason: str = "",
        robot_id: Optional[str] = None,
    ) -> None:
        """Ghi nhận khi Backend phải fallback sang HTTP vì MQTT chưa sẵn sàng."""
        rid = self._resolve_robot_id(robot_id)
        with self._lock:
            state = self._get_state_locked(rid)
            state.fallback_used += 1
            self._record_event_locked(
                stage="fallback_transport",
                direction="Backend -> Pi5",
                status="warn" if ok else "error",
                channel=transport,
                summary=f"[{rid}] Fallback {transport.upper()} ({action}): {'thành công' if ok else 'THẤT BẠI'}",
                detail=reason or ("MQTT chưa sẵn sàng nên tự chuyển sang kênh dự phòng" if ok else "Cả MQTT và kênh dự phòng đều lỗi"),
                error_source=None if ok else "network_or_pi5",
                robot_id=rid,
            )
        if ok:
            logger.info("[MQTT TRACE] ↪️ [%s] Fallback %s cho '%s' thành công (lý do: %s)", rid, transport, action, reason or "mqtt_not_ready")
        else:
            logger.warning("[MQTT TRACE] ❌ [%s] Fallback %s cho '%s' THẤT BẠI (lỗi: %s)", rid, transport, action, reason)

    def topic(self, suffix: str, robot_id: Optional[str] = None) -> str:
        rid = self._resolve_robot_id(robot_id)
        return f"{self.topic_prefix}/{rid}/{suffix.lstrip('/')}"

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
                logger.info("MQTT bridge bỏ qua: chưa cài paho-mqtt.")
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
                logger.warning("Không khởi động được MQTT bridge (%s).", exc)
                return False

    def stop(self) -> None:
        with self._lock:
            client = self._client
            self._client = None
            self._started = False
            self._broker_connected = False
            for state in self._robots.values():
                state.clock = CommandClock(required=state.clock.required)
                state.online = None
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
                self._last_error_source = None
                self._last_error_stage = None
                self._record_event_locked(
                    stage="broker_connect",
                    direction="Backend <-> Mosquitto",
                    status="ok",
                    channel="mqtt",
                    summary=f"Backend đã kết nối Mosquitto {self.broker_host}:{self.broker_port}",
                    detail=f"Subscribed multi-robot status, ack, alert, telemetry ({self.topic_prefix}/+/#)",
                )
            # A wildcard already covers the default robot. Avoid duplicate ACKs.
            client.subscribe(
                [
                    (f"{self.topic_prefix}/+/status", 1),
                    (f"{self.topic_prefix}/+/ack", 1),
                    (f"{self.topic_prefix}/+/alert", 1),
                    (f"{self.topic_prefix}/+/mission/status", 1),
                    (f"{self.topic_prefix}/+/telemetry/sensors", 0),
                    (f"{self.topic_prefix}/+/telemetry/hardware", 0),
                ]
            )
            logger.info("[MQTT TRACE] ✅ Backend đã kết nối Mosquitto %s:%d", self.broker_host, self.broker_port)
        else:
            with self._lock:
                self._broker_connected = False
                self._last_error = f"Broker rejected connection (rc={rc})"
                self._last_error_source = "broker"
                self._last_error_stage = "broker_connect"
                self._record_event_locked(
                    stage="broker_connect",
                    direction="Backend <-> Mosquitto",
                    status="error",
                    channel="mqtt",
                    summary=f"Mosquitto từ chối kết nối (rc={rc})",
                    detail=f"Kiểm tra cấu hình listener/auth trên {self.broker_host}:{self.broker_port}",
                    error_source="broker",
                )
            logger.warning("[MQTT TRACE] ❌ Backend -> Mosquitto(%s:%d) bị từ chối (rc=%s)", self.broker_host, self.broker_port, rc)

    def _on_disconnect(self, _client: Any, _userdata: Any, *args: Any) -> None:
        rc = None
        if args:
            # paho v1: (rc,); paho v2: (disconnect_flags, reason_code, properties)
            raw_rc = args[1] if len(args) >= 2 else args[0]
            rc = getattr(raw_rc, "value", raw_rc)
        with self._lock:
            was_connected = self._broker_connected
            self._broker_connected = False
            for state in self._robots.values():
                state.clock = CommandClock(required=state.clock.required)
                state.online = None
                state.mission_at = 0.0
                state.last_ack_at = state.last_ack_timeout_at = 0.0
                state.last_ack_rtt_ms = None
            if rc not in (0, None):
                self._last_error = f"Disconnected from broker (rc={rc})"
                self._last_error_source = "network_or_broker"
                self._last_error_stage = "broker_disconnect"
            if was_connected and self._started:
                self._record_event_locked(
                    stage="broker_disconnect",
                    direction="Backend <-> Mosquitto",
                    status="error",
                    channel="mqtt",
                    summary=f"Backend mất kết nối Mosquitto (rc={rc})",
                    detail=f"Mất kênh tới {self.broker_host}:{self.broker_port} — đang thử nối lại",
                    error_source="network_or_broker",
                )
        if was_connected and self._started:
            logger.warning("[MQTT TRACE] ⚠️ Backend mất kết nối Mosquitto %s:%d (rc=%s)", self.broker_host, self.broker_port, rc)

    def _on_message(self, _client: Any, _userdata: Any, msg: Any) -> None:
        try:
            payload = json.loads(msg.payload.decode("utf-8"))
            if not isinstance(payload, dict):
                return
        except Exception:
            return

        now_mono = time.monotonic()
        topic = getattr(msg, "topic", "")
        parsed = self._parse_topic(topic)
        if parsed is None:
            return
        rid, suffix = parsed

        if suffix == "mission/status":
            stamp = payload.get("ts")
            if (getattr(msg, "retain", False) or payload.get("robot_id") != rid
                    or not isinstance(stamp, (int, float)) or not abs(time.time() - stamp) <= 5):
                return
            with self._lock:
                state = self._get_state_locked(rid)
                if state.mission_status and stamp <= state.mission_status["ts"]:
                    return
                state.mission_status = payload
                state.mission_at = now_mono
                # The Pi repeats its current state every second, including after
                # Wi-Fi returns. Forward a persistent blockage once, even when
                # it began offline. Never forward a transient stop or a replay.
                avoidance = payload.get("avoidance")
                if (payload.get("state") != "RUNNING" or not isinstance(avoidance, dict)
                        or avoidance.get("phase") != "waiting"):
                    return
                obstacle = avoidance.get("obstacle_id")
                if not isinstance(obstacle, str) or not obstacle or obstacle == state.last_route_obstacle:
                    return
                state.last_route_obstacle = obstacle
            pose = payload.get("pose")
            position = dict(x=pose[0], y=pose[1]) if isinstance(pose, list) and len(pose) == 3 else None
            progress = payload.get("progress") or {}
            # Reuse the normal stuck-alert callback and notification cooldown.
            suffix = "alert"
            payload = dict(alert_type="stuck", source="pi5_nav", robot_id=rid, ts=stamp,
                           reason="Pi chưa tìm được đường tránh vật cản. Xe đang dừng chờ, cần kiểm tra tuyến.",
                           pose=position, location=payload.get("map_id"),
                           details=dict(mission_id=payload.get("mission_id"), progress=progress,
                                        obstacle_id=obstacle, elapsed_sec=avoidance.get("elapsed_sec")))

        if suffix == "status":
            is_online = bool(payload.get("online"))
            reason = payload.get("reason")
            with self._lock:
                state = self._get_state_locked(rid)
                state.clock = CommandClock(required=state.clock.required)
                state.online = is_online
                state.status_reason = reason
                state.status_at = now_mono
                if not is_online:
                    state.last_error_source = "pi5_lwt"
                    state.last_error_stage = "lwt_status"
                self._record_event_locked(
                    stage="lwt_status",
                    direction="Pi5 -> Mosquitto -> Backend",
                    status="ok" if is_online else "error",
                    channel="mqtt_lwt",
                    summary=f"Pi 5 ({rid}) {'ONLINE' if is_online else 'OFFLINE (LWT)'}",
                    detail="Pi 5 đã sẵn sàng nhận lệnh QoS 1 và đẩy cảm biến" if is_online else f"Nguyên nhân: {reason or 'lwt_disconnect'} (mất điện, rớt Wi-Fi hoặc tắt main.py)",
                    error_source=None if is_online else "pi5_lwt",
                    robot_id=rid,
                )
            if not is_online:
                logger.warning(
                    "[MQTT TRACE] ❌ LWT: Pi 5 (%s) chuyển sang OFFLINE (reason=%s)",
                    rid,
                    reason or "unknown",
                )
            else:
                logger.info("[MQTT TRACE] ✅ Status: Pi 5 (%s) ONLINE trên Mosquitto", rid)
            return

        if suffix == "telemetry/sensors":
            if getattr(msg, "retain", False):
                return
            probe_id = None
            missing = self._inspect_sensors_missing(payload)
            missing_sig = tuple(missing)
            trace_meta = payload.get("_trace") if isinstance(payload.get("_trace"), dict) else {}
            pose = payload.get("pose") if isinstance(payload.get("pose"), dict) else None
            log_event = False
            sensors_received = 0
            with self._lock:
                state = self._get_state_locked(rid)
                if state.latest_sensors_at > 0:
                    dt = now_mono - state.latest_sensors_at
                    if 0.02 <= dt <= 5.0:
                        inst = 1.0 / dt
                        state.sensor_hz = inst if state.sensor_hz <= 0 else (0.7 * state.sensor_hz + 0.3 * inst)
                link = payload.get("link")
                previous = (state.latest_sensors or {}).get("link")
                event = link.get("last_event") if isinstance(link, dict) else None
                if isinstance(event, dict) and (not isinstance(previous, dict) or event != previous.get("last_event")):
                    label = {
                        "watchdog": "Pi tự phanh vì quá hạn lệnh chạy",
                        "delayed": "Pi bỏ gói di chuyển quá trễ",
                        "disconnect": "Pi mất kết nối MQTT",
                        "emergency_stop": "Pi khóa E-STOP",
                    }.get(str(event.get("reason")))
                    if label:
                        self._record_event_locked(
                            stage="motion_link", direction="Pi5 -> Backend", status="warn",
                            channel="mqtt_qos0", summary=label, robot_id=rid,
                            detail=f"Pi ts={event.get('ts')} · trễ={link.get('dropped')} · tự phanh={link.get('timeouts')}")
                state.latest_sensors = payload
                state.latest_sensors_at = now_mono
                state.sensors_received += 1
                sensors_received = state.sensors_received
                if isinstance(trace_meta.get("pi_sent_ok"), int):
                    state.last_pi_sent_ok = trace_meta["pi_sent_ok"]
                if isinstance(trace_meta.get("pi_sent_fail"), int):
                    state.last_pi_sent_fail = trace_meta["pi_sent_fail"]
                if state.online is None:
                    state.online = True
                if (self._broker_connected and state.online and _client is self._client
                        and _client is not None and payload.get("clock_probe") is True
                        and payload.get("robot_id") == rid):
                    probe_id = state.clock.observe(payload.get("ts"), time.perf_counter())

                missing_changed = state.last_sensor_missing_sig is not None and missing_sig != state.last_sensor_missing_sig
                should_trace = (
                    state.sensors_received == 1
                    or missing_changed
                    or (now_mono - state.last_sensor_trace_at) >= 4.0
                )
                state.last_sensor_missing_sig = missing_sig
                if should_trace:
                    state.last_sensor_trace_at = now_mono
                    log_event = True
                    pose_txt = (
                        f"pose=({pose.get('x', 0):.2f}, {pose.get('y', 0):.2f}, {pose.get('yaw', 0):.0f}°)"
                        if pose is not None
                        else "pose=THIẾU"
                    )
                    hz_txt = f"{state.sensor_hz:.1f}Hz" if state.sensor_hz > 0 else "—"
                    self._record_event_locked(
                        stage="telemetry_sensors",
                        direction="Pi5 -> Mosquitto -> Backend",
                        status="warn" if missing else "ok",
                        channel="mqtt_qos0",
                        summary=f"[{rid}] Nhận cảm biến + vị trí #{state.sensors_received} ({hz_txt}) | {pose_txt}",
                        detail=(f"Đang thiếu: {', '.join(missing)}" if missing else "Đủ dữ liệu: pose, sonar (4 hướng), IMU, encoder"),
                        error_source="sensor_missing" if missing else None,
                        missing_fields=missing,
                        robot_id=rid,
                    )
            if probe_id:
                # Asynchronous only. The motion path never waits for or retries a probe.
                probe = {"action": "clock_probe", "cmd_id": probe_id, "robot_id": rid}
                try:
                    _client.publish(f"{self.topic_prefix}/{rid}/cmd/system", json.dumps(probe),
                                    qos=0, retain=False)
                except (OSError, ValueError, RuntimeError) as exc:
                    logger.debug("Clock probe not sent for %s: %s", rid, exc)
            if log_event and missing:
                logger.warning(
                    "[MQTT TRACE] ⚠️ [%s] Backend nhận sensors #%d nhưng THIẾU: [%s]",
                    rid,
                    sensors_received,
                    ", ".join(missing),
                )
            return

        if suffix == "telemetry/hardware":
            missing = self._inspect_hardware_missing(payload)
            missing_sig = tuple(missing)
            trace_meta = payload.get("_trace") if isinstance(payload.get("_trace"), dict) else {}
            bat = payload.get("battery") if isinstance(payload.get("battery"), dict) else {}
            bat_pct = bat.get("percent")
            wifi = payload.get("wifi") if isinstance(payload.get("wifi"), dict) else {}
            with self._lock:
                state = self._get_state_locked(rid)
                state.latest_hardware = payload
                state.latest_hardware_at = now_mono
                state.hardware_received += 1
                if isinstance(trace_meta.get("pi_sent_ok"), int):
                    state.last_pi_sent_ok = trace_meta["pi_sent_ok"]
                if isinstance(trace_meta.get("pi_sent_fail"), int):
                    state.last_pi_sent_fail = trace_meta["pi_sent_fail"]
                if state.online is None:
                    state.online = True

                missing_changed = state.last_hw_missing_sig is not None and missing_sig != state.last_hw_missing_sig
                should_trace = (
                    state.hardware_received == 1
                    or missing_changed
                    or (now_mono - state.last_hw_trace_at) >= 6.0
                )
                state.last_hw_missing_sig = missing_sig
                if should_trace:
                    state.last_hw_trace_at = now_mono
                    bat_txt = f"Pin {bat_pct}%" if bat_pct is not None else "Pin=THIẾU"
                    wifi_txt = wifi.get("ssid") or "Wi-Fi=THIẾU"
                    self._record_event_locked(
                        stage="telemetry_hardware",
                        direction="Pi5 -> Mosquitto -> Backend",
                        status="warn" if missing else "ok",
                        channel="mqtt_qos0",
                        summary=f"[{rid}] Nhận phần cứng #{state.hardware_received} | {bat_txt} · {wifi_txt}",
                        detail=(f"Đang thiếu: {', '.join(missing)}" if missing else "Đủ dữ liệu: pin, nguồn PMIC, Wi-Fi, LiDAR, ESP32, motor"),
                        error_source="hardware_missing" if missing else None,
                        missing_fields=missing,
                        robot_id=rid,
                    )
            return

        if suffix == "ack":
            cmd_id = str(payload.get("cmd_id") or "")
            if getattr(msg, "retain", False):
                return
            ack_ok = payload.get("ok") is True
            ack_detail = str(payload.get("detail") or "")
            if cmd_id.startswith("clock-"):
                # Probe traffic must never confirm a command or affect drive RTT/timeout metrics.
                with self._lock:
                    state = self._robots.get(rid)
                    if (state and state.online and self._broker_connected and _client is self._client
                            and ack_ok and ack_detail == "clock_probe" and payload.get("robot_id") == rid):
                        state.clock.acknowledge(cmd_id, payload.get("ts"), time.perf_counter())
                return
            with self._lock:
                state = self._get_state_locked(rid)
                state.acks_received += 1
                pending = self._pending_acks.get(cmd_id)
                if pending and pending[2] != rid:
                    return
                self._pending_acks.pop(cmd_id, None)
                rtt_ms: Optional[float] = None
                if pending is not None:
                    ev, sent_mono, _pending_rid = pending
                    rtt_ms = round((now_mono - sent_mono) * 1000.0, 1)
                    state.last_ack_rtt_ms = rtt_ms
                    state.last_ack_at = now_mono
                    self._ack_results[cmd_id] = payload
                    ev.set()
                self._record_event_locked(
                    stage="command_ack",
                    direction="Pi5 -> Mosquitto -> Backend",
                    status="ok" if ack_ok else "error",
                    channel="mqtt_qos1",
                    summary=f"[{rid}] ACK lệnh {cmd_id[:6] or '—'}: {'OK' if ack_ok else 'LỖI'}" + (f" ({rtt_ms}ms)" if rtt_ms is not None else ""),
                    detail=ack_detail or "Pi 5 đã nhận và thực thi lệnh",
                    error_source=None if ack_ok else "pi5_command_exec",
                    robot_id=rid,
                )
            return

        if suffix == "alert":
            alert_type = str(payload.get("alert_type") or payload.get("type") or "stuck").strip().lower()
            reason = str(payload.get("reason") or "Robot bị kẹt cần hỗ trợ").strip()
            source = str(payload.get("source") or "pi5_nav").strip()
            alert_payload = dict(payload)
            if not alert_payload.get("robot_id"):
                alert_payload["robot_id"] = rid
            with self._lock:
                state = self._get_state_locked(rid)
                state.latest_alert = dict(alert_payload)
                cb = self._alert_callback
                self._record_event_locked(
                    stage="robot_alert",
                    direction="Pi5 -> Mosquitto -> Backend",
                    status="error",
                    channel="mqtt_qos1",
                    summary=f"[{rid}] Cảnh báo robot [{alert_type.upper()}]: {reason}",
                    detail=f"Nguồn: {source} · Đã chuyển tiếp thông báo tới Admin",
                    error_source="pi5_stuck" if alert_type == "stuck" else "pi5_alert",
                    robot_id=rid,
                )
            logger.warning("[MQTT TRACE] 🚨 [%s] Nhận cảnh báo từ Pi 5 [%s/%s]: %s", rid, alert_type, source, reason)
            if cb is not None:
                try:
                    cb(alert_payload)
                except Exception as exc:
                    logger.warning("Lỗi callback xử lý cảnh báo MQTT từ Pi 5 (%s): %s", rid, exc)
            return

    # --- Inspection & Public query/command helpers ---

    @staticmethod
    def _inspect_sensors_missing(payload: Optional[dict[str, Any]]) -> list[str]:
        if not isinstance(payload, dict):
            return ["pose", "sonar", "imu", "encoders"]
        missing: list[str] = []
        pose = payload.get("pose")
        if not isinstance(pose, dict) or pose.get("x") is None or pose.get("y") is None:
            missing.append("pose")
        sonar = payload.get("sonar")
        if not isinstance(sonar, dict):
            missing.append("sonar")
        else:
            for side in ("front", "rear", "left", "right"):
                if sonar.get(side) is None:
                    missing.append(f"sonar.{side}")
        imu = payload.get("imu")
        if not isinstance(imu, dict) or not imu.get("available"):
            missing.append("imu")
        encoders = payload.get("encoders")
        if not isinstance(encoders, dict) or len(encoders) == 0:
            missing.append("encoders")
        return missing

    @staticmethod
    def _inspect_hardware_missing(payload: Optional[dict[str, Any]]) -> list[str]:
        if not isinstance(payload, dict):
            return ["battery", "power", "wifi", "lidar", "motor"]
        missing: list[str] = []
        battery = payload.get("battery")
        if not isinstance(battery, dict) or battery.get("percent") is None:
            missing.append("battery")
        power = payload.get("power")
        if not isinstance(power, dict) or not power.get("available", True):
            missing.append("power")
        wifi = payload.get("wifi")
        if not isinstance(wifi, dict) or not wifi.get("connected"):
            missing.append("wifi")
        elif wifi.get("link_speed_mbps") is None:
            missing.append("wifi.speed_mbps")
        lidar = payload.get("lidar")
        if not isinstance(lidar, dict) or not lidar.get("data_live"):
            missing.append("lidar")
        motor = payload.get("motor")
        if not isinstance(motor, dict) or not motor.get("connected"):
            missing.append("motor")
        return missing

    def is_broker_connected(self) -> bool:
        with self._lock:
            return self._broker_connected and self._client is not None

    def is_robot_online(self, robot_id: Optional[str] = None) -> bool:
        with self._lock:
            state = self._get_state_locked(robot_id, create=False)
            return bool(self._broker_connected and self._client is not None and state.online is True)

    def list_robots(self) -> dict[str, dict[str, Any]]:
        """Trả về tóm tắt trạng thái của tất cả robot đã xuất hiện trên Mosquitto."""
        now_mono = time.monotonic()
        with self._lock:
            out: dict[str, dict[str, Any]] = {}
            for rid, state in self._robots.items():
                hw_age = round(now_mono - state.latest_hardware_at, 2) if state.latest_hardware_at > 0 else None
                sensor_age = round(now_mono - state.latest_sensors_at, 2) if state.latest_sensors_at > 0 else None
                sensor_hz = round(state.sensor_hz, 1) if (sensor_age is not None and sensor_age <= 3.0) else 0.0
                out[rid] = {
                    "robot_id": rid,
                    "online": state.online,
                    "lwt_reason": state.status_reason,
                    "sensor_hz": sensor_hz,
                    "sensor_age_sec": sensor_age,
                    "hardware_age_sec": hw_age,
                    "last_ack_rtt_ms": state.last_ack_rtt_ms,
                    "sensors_received": state.sensors_received,
                    "hardware_received": state.hardware_received,
                }
            return out

    def get_latest_hardware(self, max_age_sec: float = 6.0, robot_id: Optional[str] = None) -> Optional[dict[str, Any]]:
        with self._lock:
            state = self._get_state_locked(robot_id, create=False)
            if not self._broker_connected or state.online is False:
                return None
            if state.latest_hardware is None or state.latest_hardware_at <= 0:
                return None
            if (time.monotonic() - state.latest_hardware_at) > max_age_sec:
                return None
            return dict(state.latest_hardware)

    def get_latest_sensors(self, max_age_sec: float = 3.0, robot_id: Optional[str] = None) -> Optional[dict[str, Any]]:
        with self._lock:
            state = self._get_state_locked(robot_id, create=False)
            if not self._broker_connected or state.online is False:
                return None
            if state.latest_sensors is None or state.latest_sensors_at <= 0:
                return None
            if (time.monotonic() - state.latest_sensors_at) > max_age_sec:
                return None
            return dict(state.latest_sensors)

    def get_latest_pose(self, max_age_sec: float = 3.0, robot_id: Optional[str] = None) -> Optional[dict[str, Any]]:
        sensors = self.get_latest_sensors(max_age_sec=max_age_sec, robot_id=robot_id)
        if not isinstance(sensors, dict):
            return None
        pose = sensors.get("pose")
        return dict(pose) if isinstance(pose, dict) else None

    def publish_confirmed_motion(self, command, *, robot_id=None, estop_id=None, speed=None):
        """Only stop commands are safe to repeat after a missing or negative ACK."""
        attempts = 2 if command in ("stop", "emergency_stop") else 1
        for _ in range(attempts):
            options = {"robot_id": robot_id, "wait_ack_sec": 0.5}
            if speed is not None:
                options["speed"] = speed
            if estop_id:
                options["estop_id"] = estop_id
            result = self.publish_motion_command(command, **options)
            ack = result.get("ack") or {}
            confirmed = result.get("ok") and result.get("acked") and ack.get("ok") is True
            if command == "emergency_stop":
                confirmed = confirmed and ack.get("emergency_stopped") is True
            if command == "reset_emergency_stop":
                confirmed = confirmed and ack.get("emergency_stopped") is False
            if command == "emergency_status":
                confirmed = confirmed and isinstance(ack.get("emergency_stopped"), bool)
            if confirmed:
                return result
        return {**result, "ok": False, "reason": result.get("reason") or ack.get("detail") or "ack_timeout"}

    def publish_motion_command(
        self,
        command: str,
        speed: Optional[int] = None,
        *,
        wait_ack_sec: float = 0.0,
        robot_id: Optional[str] = None,
        estop_id: Optional[str] = None,
    ) -> dict[str, Any]:
        """Gửi lệnh chuyển động bằng MQTT QoS 1 tới Pi 5 theo robot_id. Trả về ok=False khi không gửi được."""
        rid = self._resolve_robot_id(robot_id)
        with self._lock:
            state = self._get_state_locked(rid)
            can_send = self._broker_connected and self._client is not None
            # A missing or delayed status packet must not suppress a brake request.
            brake_without_status = state.online is None and command in ("stop", "emergency_stop")
            if not can_send or (state.online is not True and not brake_without_status):
                reason = (
                    "broker_disconnected"
                    if not self._broker_connected
                    else ("robot_offline_lwt" if state.online is False else "robot_not_seen_yet")
                )
                return {"ok": False, "robot_id": rid, "reason": f"mqtt_not_ready:{reason}"}
            client = self._client
            stamp = state.clock.timestamp(time.perf_counter(), time.time())
            if stamp is None:
                if command not in ("stop", "emergency_stop", "emergency_status", "x", "drive:0:0"):
                    return {"ok": False, "robot_id": rid, "reason": "clock_sync_pending"}
                stamp = time.time()
            cmd_id = uuid.uuid4().hex[:12]
            ev = threading.Event()
            sent_mono = time.monotonic()
            ack_timed_out = state.ack_timed_out(sent_mono)
            rtt = state.last_ack_rtt_ms if sent_mono - state.last_ack_at <= 15 else None
            if wait_ack_sec > 0:
                self._pending_acks[cmd_id] = (ev, sent_mono, rid)
            state.commands_sent += 1

        body: dict[str, Any] = {
            "cmd_id": cmd_id,
            "robot_id": rid,
            "command": command,
            "source": "admin",
            "ts": stamp,
        }
        if ack_timed_out:
            body["ack_timed_out"] = True
        elif rtt is not None:
            body["ack_rtt_ms"] = rtt
        if estop_id:
            body["estop_id"] = estop_id
        if speed is not None:
            body["speed"] = max(20, min(100, speed))

        try:
            info = client.publish(self.topic("cmd/motion", robot_id=rid), json.dumps(body), qos=1, retain=False)
            rc = getattr(info, "rc", 0)
            if rc != 0:
                with self._lock:
                    state = self._get_state_locked(rid)
                    self._pending_acks.pop(cmd_id, None)
                    state.commands_failed += 1
                    self._last_error = f"publish cmd/motion failed (rc={rc})"
                    state.last_error_source = "broker"
                    state.last_error_stage = "cmd_motion"
                    self._record_event_locked(
                        stage="cmd_motion",
                        direction="Backend -> Mosquitto -> Pi5",
                        status="error",
                        channel="mqtt_qos1",
                        summary=f"[{rid}] Gửi lệnh '{command}' THẤT BẠI (rc={rc})",
                        detail=f"Mosquitto trả mã lỗi rc={rc}; không gửi được lệnh",
                        error_source="broker",
                        robot_id=rid,
                    )
                logger.warning("[MQTT TRACE] ❌ [%s] Gửi cmd/motion '%s' thất bại (rc=%s)", rid, command, rc)
                return {"ok": False, "robot_id": rid, "reason": f"publish_rc_{rc}"}
            with self._lock:
                self._record_event_locked(
                    stage="cmd_motion",
                    direction="Backend -> Mosquitto -> Pi5",
                    status="ok",
                    channel="mqtt_qos1",
                    summary=f"[{rid}] Đã gửi lệnh '{command}'" + (f" (speed={speed}%)" if speed is not None else ""),
                    detail=f"cmd_id={cmd_id[:6]} · đang chờ ACK QoS 1 từ Pi 5",
                    robot_id=rid,
                )
            if wait_ack_sec > 0:
                acked = ev.wait(timeout=wait_ack_sec)
                with self._lock:
                    ack_data = self._ack_results.pop(cmd_id, None)
                    self._pending_acks.pop(cmd_id, None)
                    if not acked:
                        state.ack_timeouts += 1
                        state.last_ack_timeout_at = time.monotonic()
                        self._record_event_locked(
                            stage="command_ack_timeout",
                            direction="Pi5 -> Mosquitto -> Backend",
                            status="warn",
                            channel="mqtt_qos1",
                            summary=f"[{rid}] Quá hạn chờ ACK lệnh '{command}' ({wait_ack_sec:.1f}s)",
                            detail="Mosquitto đã nhận gói nhưng Pi 5 chưa phản hồi ACK kịp thời",
                            error_source="pi5_or_network",
                            robot_id=rid,
                        )
                return {"ok": True, "robot_id": rid, "cmd_id": cmd_id, "acked": acked, "ack": ack_data}
            return {"ok": True, "robot_id": rid, "cmd_id": cmd_id}
        except Exception as exc:
            with self._lock:
                state = self._get_state_locked(rid)
                self._pending_acks.pop(cmd_id, None)
                state.commands_failed += 1
                self._last_error = str(exc)
                state.last_error_source = "backend"
                state.last_error_stage = "cmd_motion"
                self._record_event_locked(
                    stage="cmd_motion",
                    direction="Backend -> Mosquitto -> Pi5",
                    status="error",
                    channel="mqtt_qos1",
                    summary=f"[{rid}] Lỗi ngoại lệ khi gửi lệnh '{command}'",
                    detail=str(exc),
                    error_source="backend",
                    robot_id=rid,
                )
            return {"ok": False, "robot_id": rid, "reason": str(exc)}

    def get_mission_status(self) -> dict[str, Any]:
        with self._lock:
            state = self._get_state_locked(self.robot_id)
            online = bool(self._broker_connected and state.online and state.mission_status
                          and time.monotonic() - state.mission_at <= 3.5)
            return {**(state.mission_status or {}), "online": online}

    def publish_system_command(
        self,
        action: str,
        payload: Optional[dict[str, Any]] = None,
        *,
        wait_ack_sec: float = 0.8,
        robot_id: Optional[str] = None,
    ) -> dict[str, Any]:
        """Gửi lệnh hệ thống (scan_360, stop, connect_lidar...) bằng MQTT QoS 1 theo robot_id."""
        rid = self._resolve_robot_id(robot_id)
        with self._lock:
            state = self._get_state_locked(rid)
            if not (self._broker_connected and self._client is not None and state.online is True):
                reason = (
                    "broker_disconnected"
                    if not self._broker_connected
                    else ("robot_offline_lwt" if state.online is False else "robot_not_seen_yet")
                )
                return {"ok": False, "robot_id": rid, "reason": f"mqtt_not_ready:{reason}"}
            client = self._client
            stamp = time.time()
            if action in ("set_eco_mode", "set_wifi_adapter"):
                stamp = state.clock.timestamp(time.perf_counter(), stamp)
                if stamp is None:
                    return {"ok": False, "robot_id": rid, "reason": "clock_sync_pending"}
            cmd_id = uuid.uuid4().hex[:12]
            ev = threading.Event()
            sent_mono = time.monotonic()
            if wait_ack_sec > 0:
                self._pending_acks[cmd_id] = (ev, sent_mono, rid)
            state.commands_sent += 1

        body = {
            "cmd_id": cmd_id,
            "robot_id": rid,
            "action": action,
            "payload": payload or {},
            "ts": stamp,
        }
        try:
            suffix = "cmd/system"
            if action in ("navigate_endpoint", "mission_lookup", "follow_route", "resume_route", "sync_map", "activate_map", "set_controller"):
                suffix = "cmd/mission"
            elif action == "wifi_radio":
                suffix = "cmd/wifi"
            info = client.publish(f"{self.topic_prefix}/{rid}/{suffix}", json.dumps(body), qos=1, retain=False)
            rc = getattr(info, "rc", 0)
            if rc != 0:
                with self._lock:
                    state = self._get_state_locked(rid)
                    self._pending_acks.pop(cmd_id, None)
                    state.commands_failed += 1
                    self._last_error = f"publish cmd/system failed (rc={rc})"
                    state.last_error_source = "broker"
                    state.last_error_stage = "cmd_system"
                    self._record_event_locked(
                        stage="cmd_system",
                        direction="Backend -> Mosquitto -> Pi5",
                        status="error",
                        channel="mqtt_qos1",
                        summary=f"[{rid}] Gửi lệnh hệ thống '{action}' THẤT BẠI (rc={rc})",
                        detail=f"Mosquitto trả mã lỗi rc={rc}",
                        error_source="broker",
                        robot_id=rid,
                    )
                return {"ok": False, "robot_id": rid, "reason": f"publish_rc_{rc}"}
            with self._lock:
                self._record_event_locked(
                    stage="cmd_system",
                    direction="Backend -> Mosquitto -> Pi5",
                    status="ok",
                    channel="mqtt_qos1",
                    summary=f"[{rid}] Đã gửi lệnh hệ thống '{action}'",
                    detail=f"cmd_id={cmd_id[:6]} · chờ ACK QoS 1",
                    robot_id=rid,
                )
            if wait_ack_sec > 0:
                acked = ev.wait(timeout=wait_ack_sec)
                with self._lock:
                    ack_data = self._ack_results.pop(cmd_id, None)
                    self._pending_acks.pop(cmd_id, None)
                    if not acked:
                        self._record_event_locked(
                            stage="command_ack_timeout",
                            direction="Pi5 -> Mosquitto -> Backend",
                            status="warn",
                            channel="mqtt_qos1",
                            summary=f"[{rid}] Quá hạn chờ ACK lệnh '{action}' ({wait_ack_sec:.1f}s)",
                            detail="Pi 5 chưa phản hồi ACK trong thời gian chờ",
                            error_source="pi5_or_network",
                            robot_id=rid,
                        )
                return {"ok": True, "robot_id": rid, "cmd_id": cmd_id, "acked": acked, "ack": ack_data}
            return {"ok": True, "robot_id": rid, "cmd_id": cmd_id}
        except Exception as exc:
            with self._lock:
                state = self._get_state_locked(rid)
                self._pending_acks.pop(cmd_id, None)
                state.commands_failed += 1
                self._last_error = str(exc)
                state.last_error_source = "backend"
                state.last_error_stage = "cmd_system"
                self._record_event_locked(
                    stage="cmd_system",
                    direction="Backend -> Mosquitto -> Pi5",
                    status="error",
                    channel="mqtt_qos1",
                    summary=f"[{rid}] Lỗi ngoại lệ khi gửi lệnh hệ thống '{action}'",
                    detail=str(exc),
                    error_source="backend",
                    robot_id=rid,
                )
            return {"ok": False, "robot_id": rid, "reason": str(exc)}

    def get_status(self, robot_id: Optional[str] = None) -> dict[str, Any]:
        """Snapshot trạng thái MQTT bridge cho bảng Hardware Connectivity (hỗ trợ đa robot)."""
        now_mono = time.monotonic()
        rid = self._resolve_robot_id(robot_id)
        with self._lock:
            state = self._get_state_locked(rid, create=False)
            wall = time.time()
            stamp = state.clock.estimate(time.perf_counter())
            hw_age = round(now_mono - state.latest_hardware_at, 2) if state.latest_hardware_at > 0 else None
            sensor_age = round(now_mono - state.latest_sensors_at, 2) if state.latest_sensors_at > 0 else None
            sensor_hz = round(state.sensor_hz, 1) if (sensor_age is not None and sensor_age <= 3.0) else 0.0
            pose = (
                dict(state.latest_sensors["pose"])
                if isinstance(state.latest_sensors, dict) and isinstance(state.latest_sensors.get("pose"), dict)
                else None
            )
            robots_summary = {
                other_id: {
                    "online": other.online,
                    "lwt_reason": other.status_reason,
                    "sensor_hz": round(other.sensor_hz, 1)
                    if (other.latest_sensors_at > 0 and (now_mono - other.latest_sensors_at) <= 3.0)
                    else 0.0,
                    "last_ack_rtt_ms": other.last_ack_rtt_ms,
                }
                for other_id, other in self._robots.items()
            }
            return {
                "enabled": self.enabled,
                "paho_installed": PAHO_AVAILABLE,
                "broker_host": self.broker_host,
                "broker_port": self.broker_port,
                "broker_connected": self._broker_connected,
                "robot_id": rid,
                "robot_online": state.online,
                "command_clock_offset_ms": round((stamp - wall) * 1000) if stamp is not None else None,
                "command_clock_pending": state.clock.required and stamp is None,
                "lwt_reason": state.status_reason,
                "last_ack_rtt_ms": state.last_ack_rtt_ms,
                "last_ack_age_sec": round(now_mono - state.last_ack_at, 2) if state.last_ack_at else None,
                "ack_timeouts": state.ack_timeouts,
                "ack_timed_out": state.ack_timed_out(now_mono),
                "motion_link": (state.latest_sensors or {}).get("link") if sensor_age is not None and sensor_age <= 3 else None,
                "sensor_hz": sensor_hz,
                "sensor_age_sec": sensor_age,
                "hardware_age_sec": hw_age,
                "sensors_received": state.sensors_received,
                "hardware_received": state.hardware_received,
                "commands_sent": state.commands_sent,
                "commands_failed": state.commands_failed,
                "acks_received": state.acks_received,
                "fallback_used": state.fallback_used,
                "latest_pose": pose,
                "last_error": self._last_error,
                "robots": robots_summary,
            }

    def get_diagnostics(self, robot_id: Optional[str] = None, lang: str = "vi") -> dict[str, Any]:
        """Chẩn đoán toàn diện 4 chặng dữ liệu MQTT, nguồn lỗi và danh sách thông tin bị thiếu theo robot_id."""
        is_en = (lang or "").strip().lower().startswith("en")
        t = lambda vi_text, en_text: en_text if is_en else vi_text
        now_mono = time.monotonic()
        rid = self._resolve_robot_id(robot_id)
        with self._lock:
            state = self._get_state_locked(rid, create=False)
            enabled = self.enabled
            broker_connected = self._broker_connected
            robot_online = state.online
            lwt_reason = state.status_reason
            last_error = self._last_error
            last_error_source = state.last_error_source or self._last_error_source
            sensors = dict(state.latest_sensors) if isinstance(state.latest_sensors, dict) else None
            hardware = dict(state.latest_hardware) if isinstance(state.latest_hardware, dict) else None
            sensor_age = round(now_mono - state.latest_sensors_at, 2) if state.latest_sensors_at > 0 else None
            hw_age = round(now_mono - state.latest_hardware_at, 2) if state.latest_hardware_at > 0 else None
            sensor_hz = round(state.sensor_hz, 1) if (sensor_age is not None and sensor_age <= 3.0) else 0.0
            sensors_received = state.sensors_received
            hardware_received = state.hardware_received
            commands_sent = state.commands_sent
            commands_failed = state.commands_failed
            acks_received = state.acks_received
            fallback_used = state.fallback_used
            last_ack_rtt_ms = state.last_ack_rtt_ms
            pi_sent_ok = state.last_pi_sent_ok
            pi_sent_fail = state.last_pi_sent_fail
            known_robots = sorted(self._robots.keys())
            events = [
                ev for ev in self._trace_events
                if robot_id is None or ev.get("robot_id") in (None, rid)
            ]

        sensors_fresh = sensor_age is not None and sensor_age <= 3.5
        hw_fresh = hw_age is not None and hw_age <= 7.0

        stale_fields: list[str] = []
        if sensor_age is not None and not sensors_fresh:
            stale_fields.append(f"telemetry/sensors ({sensor_age:.1f}s)")
        if hw_age is not None and not hw_fresh:
            stale_fields.append(f"telemetry/hardware ({hw_age:.1f}s)")

        sensor_missing = self._inspect_sensors_missing(sensors if sensors_fresh else None)
        hw_missing = self._inspect_hardware_missing(hardware if hw_fresh else None)
        missing_fields = list(dict.fromkeys(sensor_missing + hw_missing))

        # Kiểm tra từng nhóm dữ liệu chi tiết để hiển thị bảng completeness
        pose_obj = sensors.get("pose") if (sensors_fresh and isinstance(sensors, dict) and isinstance(sensors.get("pose"), dict)) else None
        sonar_obj = sensors.get("sonar") if (sensors_fresh and isinstance(sensors, dict) and isinstance(sensors.get("sonar"), dict)) else None
        imu_obj = sensors.get("imu") if (sensors_fresh and isinstance(sensors, dict) and isinstance(sensors.get("imu"), dict)) else None
        enc_obj = sensors.get("encoders") if (sensors_fresh and isinstance(sensors, dict) and isinstance(sensors.get("encoders"), dict)) else None

        bat_obj = hardware.get("battery") if (hw_fresh and isinstance(hardware, dict) and isinstance(hardware.get("battery"), dict)) else None
        pwr_obj = hardware.get("power") if (hw_fresh and isinstance(hardware, dict) and isinstance(hardware.get("power"), dict)) else None
        wifi_obj = hardware.get("wifi") if (hw_fresh and isinstance(hardware, dict) and isinstance(hardware.get("wifi"), dict)) else None
        lidar_obj = hardware.get("lidar") if (hw_fresh and isinstance(hardware, dict) and isinstance(hardware.get("lidar"), dict)) else None
        motor_obj = hardware.get("motor") if (hw_fresh and isinstance(hardware, dict) and isinstance(hardware.get("motor"), dict)) else None

        sonar_ok_sides = [s for s in ("front", "rear", "left", "right") if sonar_obj and sonar_obj.get(s) is not None]
        sonar_miss_sides = [s for s in ("front", "rear", "left", "right") if not sonar_obj or sonar_obj.get(s) is None]

        fields = [
            {
                "key": "pose",
                "label": "Vị trí (Pose)",
                "label_en": "Robot Pose",
                "present": pose_obj is not None and pose_obj.get("x") is not None and pose_obj.get("y") is not None,
                "stale": sensor_age is not None and not sensors_fresh,
                "value_preview": (
                    f"x={pose_obj.get('x', 0):.2f} y={pose_obj.get('y', 0):.2f} {pose_obj.get('yaw', 0):.0f}°"
                    if pose_obj is not None
                    else None
                ),
                "missing_detail": t(
                    "Pi 5 chưa gửi pose (kiểm tra slam_core hoặc bản robot/mqtt_bridge.py mới)",
                    "Pi 5 is not publishing pose (check slam_core or robot/mqtt_bridge.py)",
                ) if pose_obj is None else None,
            },
            {
                "key": "battery",
                "label": "Pin ước tính",
                "label_en": "Battery",
                "present": bat_obj is not None and bat_obj.get("percent") is not None,
                "stale": hw_age is not None and not hw_fresh,
                "value_preview": f"{bat_obj.get('percent')}%" if (bat_obj and bat_obj.get("percent") is not None) else None,
                "missing_detail": t(
                    "Chưa nhận được % pin từ telemetry/hardware",
                    "Battery percentage not received from telemetry/hardware",
                ) if not (bat_obj and bat_obj.get("percent") is not None) else None,
            },
            {
                "key": "power",
                "label": "Nguồn PMIC",
                "label_en": "PMIC Power",
                "present": pwr_obj is not None and bool(pwr_obj.get("available", True)),
                "stale": hw_age is not None and not hw_fresh,
                "value_preview": (
                    f"{pwr_obj.get('input_voltage_v', 0):.2f}V · {pwr_obj.get('total_power_w', 0):.1f}W"
                    if (pwr_obj and pwr_obj.get("input_voltage_v") is not None)
                    else ("OK" if (pwr_obj and pwr_obj.get("available")) else None)
                ),
                "missing_detail": t(
                    "Không đọc được PMIC (vcgencmd/hwmon trên Pi 5)",
                    "Unable to read PMIC (vcgencmd/hwmon on Pi 5)",
                ) if not (pwr_obj and pwr_obj.get("available", True)) else None,
            },
            {
                "key": "sonar",
                "label": "Siêu âm (Sonar)",
                "label_en": "Ultrasonic Sonar",
                "present": len(sonar_ok_sides) == 4,
                "stale": sensor_age is not None and not sensors_fresh,
                "value_preview": t(f"{len(sonar_ok_sides)}/4 hướng", f"{len(sonar_ok_sides)}/4 sides") if sonar_obj is not None else None,
                "missing_detail": (
                    t(f"Thiếu cảm biến: {', '.join(sonar_miss_sides)}", f"Missing sensors: {', '.join(sonar_miss_sides)}")
                    if sonar_obj is not None and sonar_miss_sides
                    else (t("ESP32 chưa gửi sonar", "ESP32 not publishing sonar") if sonar_obj is None else None)
                ),
            },
            {
                "key": "imu",
                "label": "Cảm biến IMU",
                "label_en": "IMU Gyro",
                "present": bool(imu_obj and imu_obj.get("available")),
                "stale": sensor_age is not None and not sensors_fresh,
                "value_preview": f"{imu_obj.get('yaw_rate_dps', 0)} dps" if (imu_obj and imu_obj.get("available")) else None,
                "missing_detail": t("IMU chưa sẵn sàng trên ESP32", "IMU not ready on ESP32") if not (imu_obj and imu_obj.get("available")) else None,
            },
            {
                "key": "encoders",
                "label": "Encoder bánh xe",
                "label_en": "Wheel Encoders",
                "present": bool(enc_obj and len(enc_obj) > 0),
                "stale": sensor_age is not None and not sensors_fresh,
                "value_preview": t(f"{len(enc_obj)} kênh", f"{len(enc_obj)} ch") if enc_obj else None,
                "missing_detail": t("Không có dữ liệu encoder từ ESP32", "No encoder data from ESP32") if not enc_obj else None,
            },
            {
                "key": "lidar",
                "label": "RPLiDAR 360°",
                "label_en": "RPLiDAR 360°",
                "present": bool(lidar_obj and lidar_obj.get("data_live")),
                "stale": hw_age is not None and not hw_fresh,
                "value_preview": f"{lidar_obj.get('scan_hz', 0)} Hz · {lidar_obj.get('scan_points', 0)} pts" if (lidar_obj and lidar_obj.get("data_live")) else None,
                "missing_detail": (
                    (lidar_obj.get("last_error") if lidar_obj else None)
                    or t("LiDAR chưa quét hoặc mất cổng USB", "LiDAR not scanning or USB port lost")
                ) if not (lidar_obj and lidar_obj.get("data_live")) else None,
            },
            {
                "key": "wifi",
                "label": "Wi-Fi Pi 5",
                "label_en": "Pi 5 Wi-Fi",
                "present": bool(wifi_obj and wifi_obj.get("connected")),
                "stale": hw_age is not None and not hw_fresh,
                "value_preview": (
                    f"{wifi_obj.get('ssid') or 'Wi-Fi'}"
                    + (f" · {wifi_obj.get('link_speed_mbps')} Mbps" if wifi_obj.get("link_speed_mbps") is not None else "")
                    if (wifi_obj and wifi_obj.get("connected"))
                    else None
                ),
                "missing_detail": t("Chưa đọc được trạng thái Wi-Fi Pi 5", "Unable to read Pi 5 Wi-Fi status") if not (wifi_obj and wifi_obj.get("connected")) else None,
            },
            {
                "key": "motor",
                "label": "Động cơ L298N",
                "label_en": "Motor L298N",
                "present": bool(motor_obj and motor_obj.get("connected")),
                "stale": hw_age is not None and not hw_fresh,
                "value_preview": f"{motor_obj.get('backend', 'gpio')} · {motor_obj.get('speed_percent', 0)}%" if (motor_obj and motor_obj.get("connected")) else None,
                "missing_detail": t("Motor chưa kết nối hoặc đang ở chế độ mock", "Motor disconnected or in mock mode") if not (motor_obj and motor_obj.get("connected")) else None,
            },
        ]

        # Chẩn đoán nguyên nhân gốc (lỗi do cái gì, lỗi ở đâu)
        if not enabled:
            diagnosis = {
                "has_issue": True,
                "error_source": "config",
                "title": t("MQTT đang bị tắt trong cấu hình Backend", "MQTT is disabled in Backend config"),
                "reason": t("MQTT_ENABLED=false trong backend/.env", "MQTT_ENABLED=false in backend/.env"),
                "suggestion": t(
                    "Đặt MQTT_ENABLED=true và MQTT_BROKER_HOST=100.93.152.7 trong backend/.env rồi khởi động lại uvicorn.",
                    "Set MQTT_ENABLED=true and MQTT_BROKER_HOST in backend/.env, then restart uvicorn.",
                ),
            }
        elif not PAHO_AVAILABLE:
            diagnosis = {
                "has_issue": True,
                "error_source": "backend",
                "title": t("Backend chưa cài thư viện paho-mqtt", "Backend is missing paho-mqtt package"),
                "reason": t(
                    "Thiếu gói paho-mqtt trong môi trường Python đang chạy uvicorn",
                    "paho-mqtt is not installed in the Python environment running uvicorn",
                ),
                "suggestion": t(
                    "Chạy: pip install paho-mqtt rồi khởi động lại Backend.",
                    "Run: pip install paho-mqtt and restart the Backend.",
                ),
            }
        elif not broker_connected:
            diagnosis = {
                "has_issue": True,
                "error_source": last_error_source or "broker_or_network",
                "title": t(
                    f"Backend không kết nối được tới Mosquitto ({self.broker_host}:{self.broker_port})",
                    f"Backend cannot connect to Mosquitto ({self.broker_host}:{self.broker_port})",
                ),
                "reason": last_error or t(
                    "Pi 5 mất mạng Tailscale/Wi-Fi, Mosquitto chưa chạy, hoặc cổng 1883 bị chặn.",
                    "Pi 5 lost Tailscale/Wi-Fi, Mosquitto is not running, or port 1883 is blocked.",
                ),
                "suggestion": t(
                    "Kiểm tra Tailscale (`tailscale status`), kiểm tra nguồn Pi 5, và chạy `sudo systemctl status mosquitto` trên Pi 5.",
                    "Check Tailscale (`tailscale status`), Pi 5 power, and run `sudo systemctl status mosquitto` on Pi 5.",
                ),
            }
        elif robot_online is False:
            diagnosis = {
                "has_issue": True,
                "error_source": "pi5_lwt",
                "title": t(
                    "Pi 5 đang OFFLINE (Mosquitto LWT báo ngắt kết nối)",
                    "Pi 5 is OFFLINE (Mosquitto LWT disconnect)",
                ),
                "reason": t(
                    f"LWT reason={lwt_reason or 'lwt_disconnect'} — `python3 main.py` đã tắt, Pi 5 bị sập nguồn/tụt áp hoặc rớt mạng đột ngột.",
                    f"LWT reason={lwt_reason or 'lwt_disconnect'} — `main.py` stopped, Pi 5 lost power, or network dropped.",
                ),
                "suggestion": t(
                    "Kiểm tra nguồn 5V/5A và chạy lại `python3 main.py` trong thư mục `~/HCROBOT/robot` trên Pi 5.",
                    "Check 5V/5A power supply and restart `hcrobot.service` on Pi 5.",
                ),
            }
        elif robot_online is None and not sensors_fresh and not hw_fresh:
            diagnosis = {
                "has_issue": True,
                "error_source": "pi5_not_publishing",
                "title": t(
                    "Backend đã nối Mosquitto nhưng chưa thấy Pi 5 gửi dữ liệu",
                    "Connected to Mosquitto, waiting for Pi 5 telemetry",
                ),
                "reason": t(
                    "Mosquitto trên Pi 5 đang chạy nhưng `main.py` trên Pi 5 chưa bật hoặc `robot/settings.yaml` chưa bật `mqtt.enabled: true`.",
                    "Mosquitto is running on Pi 5, but `main.py` is not started or `mqtt.enabled` is false in `settings.yaml`.",
                ),
                "suggestion": t(
                    "Chạy `python3 main.py` trên Pi 5 và kiểm tra log `[MQTT TRACE]`.",
                    "Start `hcrobot.service` on Pi 5 and inspect `[MQTT TRACE]` logs.",
                ),
            }
        elif not sensors_fresh or not hw_fresh:
            diagnosis = {
                "has_issue": True,
                "error_source": "telemetry_stale",
                "title": t(
                    "Dữ liệu từ Pi 5 bị gián đoạn / quá cũ (Stale)",
                    "Pi 5 telemetry is interrupted or stale",
                ),
                "reason": t(
                    f"Kênh bị trễ: {', '.join(stale_fields) or 'chưa nhận đủ gói telemetry'}. Có thể Wi-Fi Pi 5 chập chờn hoặc main.py bị treo.",
                    f"Stale channels: {', '.join(stale_fields) or 'incomplete telemetry'}. Pi 5 Wi-Fi may be unstable or main.py stalled.",
                ),
                "suggestion": t(
                    "Kiểm tra tín hiệu Wi-Fi Pi 5, tắt Wi-Fi Power Save và xem terminal Pi 5.",
                    "Check Pi 5 Wi-Fi signal, disable Wi-Fi Power Save, and inspect Pi 5 logs.",
                ),
            }
        elif missing_fields:
            diagnosis = {
                "has_issue": True,
                "error_source": "sensor_missing",
                "title": t(
                    f"MQTT chạy ổn nhưng đang thiếu {len(missing_fields)} trường dữ liệu",
                    f"MQTT is running but missing {len(missing_fields)} telemetry field(s)",
                ),
                "reason": t(f"Thiếu: {', '.join(missing_fields)}", f"Missing: {', '.join(missing_fields)}"),
                "suggestion": t(
                    "Kiểm tra dây USB ESP32/RPLiDAR, nguồn Pi 5, hoặc git pull bản robot/mqtt_bridge.py mới để gửi kèm pose.",
                    "Check ESP32/RPLiDAR USB cables, Pi 5 power, or update robot/mqtt_bridge.py.",
                ),
            }
        else:
            diagnosis = {
                "has_issue": False,
                "error_source": None,
                "title": t(
                    "Toàn bộ luồng MQTT Pi 5 ↔ Mosquitto ↔ Backend hoạt động bình thường",
                    "Full MQTT pipeline (Pi 5 ↔ Mosquitto ↔ Backend) is healthy",
                ),
                "reason": t(
                    f"Đủ dữ liệu Pin, Cảm biến, Vị trí ({sensor_hz} Hz).",
                    f"All Battery, Sensor, and Pose telemetry active ({sensor_hz} Hz).",
                ),
                "suggestion": None,
            }

        # 4 chặng dữ liệu (Pipeline)
        stage_pi5_collect_status = (
            "error"
            if (not broker_connected or robot_online is False or (not sensors_fresh and not hw_fresh))
            else ("warn" if missing_fields else "ok")
        )
        stage_pi5_broker_status = (
            "error"
            if not broker_connected
            else (
                "ok"
                if (robot_online is True and (sensors_fresh or hw_fresh) and (pi_sent_fail or 0) == 0)
                else ("warn" if (robot_online is True and (pi_sent_fail or 0) > 0) else "error")
            )
        )
        stage_broker_backend_status = (
            "ok"
            if (broker_connected and sensors_fresh and hw_fresh)
            else ("warn" if broker_connected else "error")
        )
        stage_cmd_status = (
            "idle"
            if commands_sent == 0 and fallback_used == 0
            else ("error" if commands_failed > 0 else ("warn" if fallback_used > 0 else "ok"))
        )

        stages = [
            {
                "id": "pi5_collect",
                "title": "1. Pi 5 đọc phần cứng & vị trí",
                "title_en": "1. Pi 5 Sensor & Pose Collect",
                "status": stage_pi5_collect_status,
                "summary": (
                    t(
                        f"Thiếu {len(missing_fields)} trường: {', '.join(missing_fields[:4])}",
                        f"Missing {len(missing_fields)} fields: {', '.join(missing_fields[:4])}",
                    )
                    if (stage_pi5_collect_status == "warn" and missing_fields)
                    else (
                        t("Đủ Pin, Cảm biến, Vị trí", "Battery, Sensors & Pose OK")
                        if stage_pi5_collect_status == "ok"
                        else t("Chưa nhận được gói mới từ Pi 5", "No recent packet from Pi 5")
                    )
                ),
            },
            {
                "id": "pi5_to_broker",
                "title": "2. Pi 5 → Mosquitto Broker",
                "title_en": "2. Pi 5 → Mosquitto Broker",
                "status": stage_pi5_broker_status,
                "summary": (
                    t("Không kiểm tra được (Backend mất kết nối Mosquitto)", "Unavailable (Backend disconnected from Mosquitto)")
                    if not broker_connected
                    else (
                        t(
                            f"Online · Pi gửi OK={pi_sent_ok if pi_sent_ok is not None else '—'}, Fail={pi_sent_fail or 0}",
                            f"Online · Pi sent OK={pi_sent_ok if pi_sent_ok is not None else '—'}, Fail={pi_sent_fail or 0}",
                        )
                        if robot_online is True
                        else (
                            f"LWT OFFLINE ({lwt_reason or 'disconnect'})"
                            if robot_online is False
                            else t("Chờ Pi 5 kết nối Mosquitto", "Waiting for Pi 5 to connect to Mosquitto")
                        )
                    )
                ),
            },
            {
                "id": "broker_to_backend",
                "title": "3. Mosquitto → Backend FastAPI",
                "title_en": "3. Mosquitto → Backend FastAPI",
                "status": stage_broker_backend_status,
                "summary": (
                    t(
                        f"Đã nối {self.broker_host}:{self.broker_port} · {sensor_hz} Hz · {sensors_received} sensors / {hardware_received} hw",
                        f"Connected {self.broker_host}:{self.broker_port} · {sensor_hz} Hz · {sensors_received} sensors / {hardware_received} hw",
                    )
                    if broker_connected
                    else t(
                        f"Mất kết nối tới {self.broker_host}:{self.broker_port}",
                        f"Disconnected from {self.broker_host}:{self.broker_port}",
                    )
                ),
            },
            {
                "id": "backend_commands",
                "title": "4. Lệnh QoS 1 & ACK (2 chiều)",
                "title_en": "4. QoS 1 Commands & ACK",
                "status": stage_cmd_status,
                "summary": (
                    t(
                        f"Gửi {commands_sent} · ACK {acks_received}"
                        + (f" ({round(last_ack_rtt_ms)}ms)" if last_ack_rtt_ms is not None else "")
                        + (f" · Lỗi {commands_failed}" if commands_failed else "")
                        + (f" · Fallback {fallback_used}" if fallback_used else ""),
                        f"Sent {commands_sent} · ACK {acks_received}"
                        + (f" ({round(last_ack_rtt_ms)}ms)" if last_ack_rtt_ms is not None else "")
                        + (f" · Err {commands_failed}" if commands_failed else "")
                        + (f" · Fallback {fallback_used}" if fallback_used else ""),
                    )
                    if (commands_sent > 0 or fallback_used > 0)
                    else t("Chưa có lệnh điều khiển nào (sẵn sàng)", "No commands sent yet (ready)")
                ),
            },
        ]

        return {
            "checked_at": round(time.time(), 3),
            "broker": f"{self.broker_host}:{self.broker_port}",
            "robot_id": rid,
            "known_robots": known_robots,
            "overall_status": (
                "healthy"
                if not diagnosis["has_issue"]
                else ("degraded" if diagnosis["error_source"] in ("sensor_missing", "telemetry_stale") else "error")
            ),
            "diagnosis": diagnosis,
            "stages": stages,
            "fields": fields,
            "missing_fields": missing_fields,
            "stale_fields": stale_fields,
            "latest_pose": (
                {**pose_obj, "age_sec": sensor_age}
                if pose_obj is not None
                else None
            ),
            "counters": {
                "sensors_received": sensors_received,
                "hardware_received": hardware_received,
                "sensor_hz": sensor_hz,
                "sensor_age_sec": sensor_age,
                "hardware_age_sec": hw_age,
                "commands_sent": commands_sent,
                "commands_failed": commands_failed,
                "acks_received": acks_received,
                "last_ack_rtt_ms": last_ack_rtt_ms,
                "fallback_used": fallback_used,
                "pi_sent_ok": pi_sent_ok,
                "pi_sent_fail": pi_sent_fail,
            },
            "events": events[:60],
        }


def create_default_mqtt_bridge() -> BackendMQTTBridge:
    from app.core.config import settings

    return BackendMQTTBridge(
        enabled=settings.MQTT_ENABLED,
        broker_host=settings.mqtt_host,
        broker_port=settings.MQTT_BROKER_PORT,
        username=settings.MQTT_USERNAME,
        password=settings.MQTT_PASSWORD,
        robot_id=settings.MQTT_ROBOT_ID,
        topic_prefix=settings.MQTT_TOPIC_PREFIX,
        keepalive=settings.MQTT_KEEPALIVE,
    )


mqtt_bridge = create_default_mqtt_bridge()
