"""ROS Jazzy smoke test. Use an isolated ROS domain and no MQTT, WebSocket or GPIO."""
import json
import os
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

def main():
    profile = Path(__file__).resolve().parents[1] / "config" / "pi-nav.mode"
    mode = profile.read_text().strip() if profile.exists() else os.getenv("HCROBOT_PI_NAV_MODE", "endpoint-route")
    assert mode in ("endpoint", "endpoint-route")
    with tempfile.TemporaryDirectory() as home, patch.dict(os.environ, {
        "HCROBOT_PI_NAV_MODE": mode,
        "HOME": home, "ROS_DOMAIN_ID": "172", "ROS_AUTOMATIC_DISCOVERY_RANGE": "LOCALHOST",
        "RMW_IMPLEMENTATION": "rmw_fastrtps_cpp", "HCROBOT_PI_NAV": "1",
        "HCROBOT_MODE": "NAVIGATION", "HCROBOT_MAP_NAME": "test", "HCROBOT_MAP_VERSION": "v1",
        "PI5_IP": "127.0.0.1", "MQTT_BROKER_HOST": "127.0.0.1", "MQTT_ROBOT_ID": "test",
        "HCROBOT_ALLOW_CMD_VEL_ODOM": "0", "HCROBOT_ALLOW_LIDAR_ODOM_FALLBACK": "0",
    }):
        import rclpy
        from rclpy.action import ActionServer
        from nav_msgs.msg import OccupancyGrid
        from nav2_msgs.action import FollowPath, NavigateToPose
        from std_msgs.msg import String
        from lidar_ws_to_ros2 import LidarWsToRos2Bridge
        from ros2_mqtt_cmd import Ros2MqttMotionClient

        rclpy.init()
        with patch.object(Ros2MqttMotionClient, "start", return_value=True):
            node = LidarWsToRos2Bridge()
        runner = node.mission
        received = []
        tracked = []

        def execute(handle):
            received.append(handle.request.pose)
            handle.succeed()
            return NavigateToPose.Result()

        def follow(handle):
            tracked.append(handle.request)
            handle.succeed()
            return FollowPath.Result()

        server = ActionServer(node, NavigateToPose, "/navigate_to_pose", execute)
        follow_server = ActionServer(node, FollowPath, "/follow_path", follow)
        try:
            ros = node.mqtt_cmd
            ros._connected = True
            from unittest.mock import Mock
            ros._client = Mock()
            def reply(topic, raw, **_kwargs):
                if topic == ros.motion_topic:
                    message = json.loads(raw)
                    assert message["source"] == "pi_nav"
                    ack = json.dumps({"cmd_id": message["cmd_id"], "ok": True})
                    ros._on_message(None, None, SimpleNamespace(topic=ros.topic("ack"), retain=False, payload=ack))
                return SimpleNamespace(rc=0)

            ros._client.publish.side_effect = reply
            assert not ros.publish_command("forward")
            grid = OccupancyGrid()
            grid.header.frame_id = "map"
            grid.info.width = grid.info.height = 2
            grid.info.resolution = 1.0
            grid.data = [0, 0, -1, 100]
            node.on_speed_mask(grid)
            runner.nav.static(grid)
            runner.nav.mask(grid)
            runner.nav.cost(grid)
            assert runner.nav.target_blocked({"x": 1.5, "y": 1.5})
            assert runner.nav.target_blocked({"x": -0.1, "y": 0.5})
            node.has_prev_encoder_ticks = node.pi_ws_connected = True
            node.encoder_guard.clean_samples = 10
            node.last_scan_points = 100
            node.pi_status = {"nav_session": "test", "controller": "pi", "sonar_age": 0.01,
                              "sonar": {"front": 150, "left": 70, "right": 70, "rear": 80},
                              "thresholds": {"forward": 45, "left": 18, "right": 18, "turn_clearance": 25}}
            deadline = time.monotonic() + 8
            sent = False
            while runner.latest["state"] != "SUCCEEDED":
                now = time.monotonic()
                assert now < deadline, (runner.latest, runner.nav.blocked(now))
                node.last_encoder_time = node.last_scan_time = node.pi_status_time = now
                runner.nav.cost(grid)
                state = String(data=json.dumps(dict(state="LOCALIZED", motion_allowed=True,
                                                    pose=[0, 0, 0], map="test")))
                node.on_localization_state(state)
                runner.nav.localization(state)
                if not sent and not runner.nav.blocked(now):
                    runner.enqueue(dict(robot_id="test", cmd_id="cmd", action="navigate_endpoint",
                                        ts=time.time(), payload=dict(session="test", map_id="test",
                                        map_version="v1", mission_id="c"*32, x=1.5, y=0.5, yaw=0)))
                    sent = True
                rclpy.spin_once(node, timeout_sec=0.05)
            assert len(received) == 1 and received[0].header.frame_id == "map"
            assert received[0].pose.position.x == 1.5 and ros.nav_session is None
            print("ROS NavigateToPose accepted once, SUCCEEDED, motor gate closed")

            if mode == "endpoint":
                assert runner.endpoint_only and not runner.nav.follow_ready() and ros.on_persons is None
                assert not ros.stop_pending
                runner.enqueue(dict(robot_id="test", cmd_id="route", action="follow_route",
                                    ts=time.time(), payload={}))
                runner.tick()
                messages = [json.loads(c.args[1]) for c in ros._client.publish.call_args_list
                            if c.args[0] == ros.topic("ack")]
                assert messages[-1]["detail"] == "endpoint_only" and not messages[-1]["ok"]
                assert len(received) == 1 and not tracked and ros.nav_session is None
                print("Endpoint-only package: route refused, vision off, brake acknowledged")
                return

            start = dict(x=0.5, y=0.5, yaw=0)
            end = dict(x=1.5, y=0.5, yaw=0)
            route_id = "d" * 32
            sent = False
            while runner.latest.get("mission_id") != route_id or runner.latest["state"] != "SUCCEEDED":
                now = time.monotonic()
                node.pi_motion = ("stop", now)
                assert now < deadline, runner.latest
                node.last_encoder_time = node.last_scan_time = node.pi_status_time = now
                runner.nav.cost(grid)
                state = String(data=json.dumps(dict(state="LOCALIZED", motion_allowed=True,
                                                    pose=[0.5, 0.5, 0], map="test")))
                node.on_localization_state(state)
                runner.nav.localization(state)
                if not sent and runner.nav.follow_ready():
                    runner.enqueue(dict(robot_id="test", cmd_id="route", action="follow_route",
                                        ts=time.time(), payload=dict(session="test", map_id="test",
                                        map_version="v1", mission_id=route_id, route_id="test-loop",
                                        points=[start, end, start], repeat_count=2)))
                    sent = True
                rclpy.spin_once(node, timeout_sec=0.05)
            assert len(received) == 2 and received[-1].pose.position.x == 0.5
            assert [goal.path.poses[-1].pose.position.x for goal in tracked] == [1.5, 0.5] * 2
            assert all(goal.controller_id == "FollowDrawnPath" and goal.path.header.frame_id == "map"
                       and len(goal.path.poses) == 21 for goal in tracked)
            assert runner.latest["progress"] == dict(lap=2, point_index=2)
            assert ros.nav_session is None and not ros.stop_pending
            brakes = [json.loads(call.args[1]) for call in ros._client.publish.call_args_list
                      if call.args[0] == ros.motion_topic]
            assert len(brakes) >= 6 and all(cmd["command"] == "stop" for cmd in brakes)
            print("ROS FollowPath: two laps, four legs, SUCCEEDED, motor gate closed")
        finally:
            runner.close()
            follow_server.destroy()
            server.destroy()
            node.destroy_node()
            rclpy.shutdown()


if __name__ == "__main__":
    main()
