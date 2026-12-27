"""Common broker settings and MQTT publishers for services on the Pi."""
import json
import logging
import os
from pathlib import Path
import threading
import time
import uuid

logger = logging.getLogger(__name__)


def create_client(client_id: str):
    import paho.mqtt.client as mqtt
    callback_api = getattr(mqtt, "CallbackAPIVersion", None)
    if callback_api is not None:
        return mqtt.Client(callback_api.VERSION2, client_id=client_id, clean_session=True)
    return mqtt.Client(client_id=client_id, clean_session=True)


def broker_settings(robot=None):
    if robot is None:
        import yaml
        with Path(__file__).with_name("settings.yaml").open(encoding="utf-8") as f:
            robot = yaml.safe_load(f)["robot"]
    cfg = robot.get("mqtt") or {}
    env = os.getenv
    return dict(
        enabled=env("HCROBOT_MQTT_ENABLED", str(cfg.get("enabled", True))).lower() in ("true", "yes", "on", "1"),
        broker_host=env("HCROBOT_MQTT_BROKER") or cfg.get("broker_host") or "127.0.0.1",
        broker_port=int(env("HCROBOT_MQTT_PORT") or cfg.get("broker_port", 1883)),
        username=env("HCROBOT_MQTT_USERNAME") or cfg.get("username") or None,
        password=env("HCROBOT_MQTT_PASSWORD") or cfg.get("password") or None,
        topic_prefix=str(cfg.get("topic_prefix") or "hcrobot").strip("/"),
        robot_id=str(robot.get("id") or "hc_pi5_01"),
        keepalive=int(cfg.get("keepalive", 10)),
    )


def publish_json(client, topic, data, qos=0):
    if client is None or not client.is_connected():
        return False
    try:
        return client.publish(topic, json.dumps(data, allow_nan=False), qos=qos, retain=False).rc == 0
    except Exception:
        logger.exception("MQTT publish failed: %s", topic)
        return False


class MotionPublisher:
    def publish_motion(self, command, speed=None, *, source="pi_manual", cmd_id=None):
        body = {"command": command, "source": source, "ts": time.time(), "cmd_id": cmd_id or uuid.uuid4().hex[:12]}
        if speed is not None:
            body["speed"] = speed
        return publish_json(self._client, self.topic("cmd/motion"), body, qos=int(command in ("stop", "emergency_stop")))


class PiServiceClient(MotionPublisher):
    """Standalone Pi process. Does not subscribe to commands or own the robot LWT."""
    def __init__(self, role, settings=None):
        self.role = role
        self._waiting = {}
        self._waiting_lock = threading.Lock()
        self.cfg = settings or broker_settings()
        self._client = None
        self.vision_until = 0.0
        self._video_link = None

    def topic(self, suffix):
        return f"{self.cfg['topic_prefix']}/{self.cfg['robot_id']}/{suffix}"

    def start(self):
        if not self.cfg["enabled"]:
            raise RuntimeError("MQTT is disabled")
        client = create_client(f"hcrobot-{self.role}-{self.cfg['robot_id']}-{os.getpid()}")
        if self.cfg["username"]:
            client.username_pw_set(self.cfg["username"], self.cfg["password"])
        if self.role in ("vision", "lidar", "camera"):
            client.on_connect = self._on_connect
            client.on_message = self._on_message
        self._client = client
        client.connect_async(self.cfg["broker_host"], self.cfg["broker_port"], self.cfg["keepalive"])
        client.loop_start()

    def _on_connect(self, client, userdata, flags, reason, *args):
        self.vision_until = 0.0
        if getattr(reason, "value", reason) == 0:
            if self.role == "lidar":
                client.subscribe(self.topic("ack"), qos=1)
            elif self.role == "camera":
                client.subscribe(self.topic("telemetry/sensors"), qos=0)
            else:
                client.subscribe(self.topic("vision/request"), qos=0)

    def publish_motion(self, command, speed=None, *, source="pi_manual", cmd_id=None):
        if self.role != "lidar":
            return super().publish_motion(command, speed, source=source, cmd_id=cmd_id)
        cmd_id = uuid.uuid4().hex
        done = threading.Event()
        ack = {}
        with self._waiting_lock:
            self._waiting[cmd_id] = (done, ack)
        try:
            if not super().publish_motion(command, speed, source=source, cmd_id=cmd_id):
                return False
            return (done.wait(0.5) and ack.get("ok") is True
                    and (command != "emergency_stop" or ack.get("emergency_stopped") is True))
        finally:
            with self._waiting_lock:
                self._waiting.pop(cmd_id, None)

    @property
    def eco_active(self):
        return bool(self._video_link and self._video_link[3] and time.monotonic() - self._video_link[1] <= 4)

    @property
    def video_limited(self):
        # A standalone camera can run without the motion service. Once connected,
        # keep the stream small if the local broker or motion service disappears.
        sample = self._video_link
        return sample is not None and (sample[0] or time.monotonic() - sample[1] > 4)

    def _on_message(self, client, userdata, msg):
        if self.role == "camera":
            if msg.retain or msg.topic != self.topic("telemetry/sensors"):
                return
            try:
                payload = json.loads(msg.payload)
                weak = payload["link"]["weak"]
                ts = float(payload["ts"])
                if (isinstance(weak, bool) and abs(time.time() - ts) <= 3
                        and (self._video_link is None or ts >= self._video_link[2]
                             or time.monotonic() - self._video_link[1] > 4)):
                    self._video_link = (weak, time.monotonic(), ts, payload.get("eco_active") is True)
            except (ValueError, KeyError, TypeError, OverflowError):
                pass
            return
        if not msg.retain and msg.topic == self.topic("ack") and self.role == "lidar":
            try:
                payload = json.loads(msg.payload)
                with self._waiting_lock:
                    waiter = self._waiting.get(payload["cmd_id"])
                    if waiter:
                        done, ack = waiter
                        ack.update(payload)
                        done.set()
            except (TypeError, ValueError, KeyError):
                pass
            return
        if msg.retain or msg.topic != self.topic("vision/request"):
            return
        try:
            ts = float(json.loads(msg.payload)["ts"])
            if abs(time.time() - ts) <= 2:
                self.vision_until = time.monotonic() + 5
        except (ValueError, TypeError, KeyError, OverflowError):
            return

    def vision_requested(self, now):
        return now < self.vision_until and self._client is not None and self._client.is_connected()

    def publish_persons(self, data):
        return publish_json(self._client, self.topic("vision/persons"), data)

    def close(self):
        if self._client is not None:
            self._client.disconnect()
            self._client.loop_stop()
