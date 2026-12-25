"""Common broker settings and MQTT publishers for services on the Pi."""
import json
import logging
import os
from pathlib import Path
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
    def publish_motion(self, command, speed=None):
        body = {"command": command, "ts": time.time(), "cmd_id": uuid.uuid4().hex[:12]}
        if speed is not None:
            body["speed"] = speed
        return publish_json(self._client, self.topic("cmd/motion"), body, qos=int(command == "stop"))


class PiServiceClient(MotionPublisher):
    """Standalone Pi process. Does not subscribe to commands or own the robot LWT."""
    def __init__(self, role, settings=None):
        self.role = role
        self.cfg = settings or broker_settings()
        self._client = None
        self.vision_until = 0.0

    def topic(self, suffix):
        return f"{self.cfg['topic_prefix']}/{self.cfg['robot_id']}/{suffix}"

    def start(self):
        if not self.cfg["enabled"]:
            raise RuntimeError("MQTT is disabled")
        client = create_client(f"hcrobot-{self.role}-{self.cfg['robot_id']}-{os.getpid()}")
        if self.cfg["username"]:
            client.username_pw_set(self.cfg["username"], self.cfg["password"])
        if self.role == "vision":
            client.on_connect = self._on_connect
            client.on_message = self._on_message
        self._client = client
        client.connect_async(self.cfg["broker_host"], self.cfg["broker_port"], self.cfg["keepalive"])
        client.loop_start()

    def _on_connect(self, client, userdata, flags, reason, *args):
        self.vision_until = 0.0
        if getattr(reason, "value", reason) == 0:
            client.subscribe(self.topic("vision/request"), qos=0)

    def _on_message(self, client, userdata, msg):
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
