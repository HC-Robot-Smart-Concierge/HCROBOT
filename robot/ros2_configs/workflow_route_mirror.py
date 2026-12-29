"""Send a route snapshot before motion, then only heartbeat from the ROS execution loop."""
import json
import threading
import time
import uuid

from ros2_mqtt_cmd import Ros2MqttMotionClient, _create_paho_client


class RouteMirror:
    def __init__(self):
        self.cfg = Ros2MqttMotionClient.from_env(default_host="")
        if not self.cfg.enabled or not self.cfg.username or not self.cfg.password:
            raise RuntimeError("Missing MQTT configuration for route standby")
        self.mid = uuid.uuid4().hex
        self.client = _create_paho_client("mirror-" + self.mid[:16])
        self.client.username_pw_set(self.cfg.username, self.cfg.password)
        self.client.on_connect = self.connected
        self.client.on_message = self.message
        self.client.on_disconnect = lambda *_: self.failed.set()
        self.failed = threading.Event()
        self.ready = threading.Event()
        self.accepted = threading.Event()
        self.seq = self.confirmed = 0
        self.last_ack = self.sent = 0
        self.index = -1
        self.client.connect_async(self.cfg.broker_host, self.cfg.broker_port, 8)
        self.client.loop_start()

    def connected(self, client, _userdata, _flags, rc, *_):
        if rc == 0:
            client.subscribe(self.cfg.topic("ack"), qos=1)
            self.ready.set()

    def message(self, _client, _userdata, msg):
        if msg.retain:
            return
        try:
            data = json.loads(msg.payload)
            prefix, seq = data["cmd_id"].split(":")
            if prefix != self.mid or abs(time.time() - float(data["ts"])) > 1:
                return
            seq = int(seq)
            if not self.confirmed < seq <= self.seq:
                return
            if data["ok"] is not True or data["detail"] != "standby_ready":
                self.failed.set()
                return
            self.confirmed = seq
            self.last_ack = time.monotonic()
            self.accepted.set()
        except (KeyError, AttributeError, ValueError, TypeError):
            return

    def send(self, action, **fields):
        self.seq += 1
        self.sent = time.monotonic()
        body = dict(action=action, cmd_id=f"{self.mid}:{self.seq}", ts=time.time(),
                    robot_id=self.cfg.robot_id, payload=dict(mission_id=self.mid, seq=self.seq, **fields))
        if self.client.publish(self.cfg.topic("cmd/mission"), json.dumps(body, allow_nan=False),
                               qos=1, retain=False).rc:
            self.failed.set()

    def begin(self, node, targets):
        if not self.ready.wait(3):
            raise RuntimeError("Pi standby MQTT offline")
        node.check_control()
        self.send("standby_begin", map_id=node.plan["map_id"], map_version=node.plan["standby_version"],
                  workflow_run=node.control.name.removesuffix(".control.json"), step_offset=node.index,
                  route_id=targets[0]["source_route_id"], repeat_count=1,
                  points=[dict(x=t["target_x"], y=t["target_y"], yaw=t.get("target_yaw") or 0)
                          for t in targets])
        if not self.accepted.wait(2) or self.failed.is_set():
            raise RuntimeError("Pi did not confirm route standby")
        node.check_control()

    def tick(self):
        now = time.monotonic()
        if self.failed.is_set() or now - self.last_ack > 1.1:
            raise RuntimeError("Pi standby link lost. Check Pi mission status before resuming.")
        if now - self.sent >= .2:
            self.send("standby_tick", index=self.index)

    def close(self):
        try:
            if self.client.is_connected():
                self.send("standby_end")
        finally:
            self.client.disconnect()
            self.client.loop_stop()
