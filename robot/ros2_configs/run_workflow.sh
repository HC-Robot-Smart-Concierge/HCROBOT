#!/usr/bin/env bash
# Does not start Navigation, mapping, or exploration. Uses an already-ready robot.
set -eo pipefail
source /opt/ros/jazzy/setup.bash
set -u
export ROS_DOMAIN_ID="${ROS_DOMAIN_ID:-0}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ "${1:-}" == "--probe-localization" ]]; then
    # A worker may share a database with a machine running Navigation. Probe the
    # same ROS graph this script will run on, using only new publications.
    python3 - "$SCRIPT_DIR" "${2:-}" <<'PY'
import json
import os
import sys
import time

import rclpy
from nav2_msgs.action import FollowPath, NavigateThroughPoses, NavigateToPose
from nav_msgs.msg import OccupancyGrid
from rclpy.action import ActionClient
from rclpy.qos import DurabilityPolicy, QoSProfile, ReliabilityPolicy
from std_msgs.msg import String

sys.path.insert(0, sys.argv[1])
from workflow_navigation_logic import readiness_reason

rclpy.init()
node = rclpy.create_node('workflow_worker_probe')
samples = {}

def receive(topic, msg):
    try:
        data = json.loads(msg.data)
    except ValueError:
        return
    if isinstance(data, dict):
        samples[topic] = (data, time.monotonic())

def receive_costmap(msg):
    if msg.header.frame_id.lstrip('/') == 'map' and msg.data:
        samples['costmap'] = time.monotonic()

try:
    qos = QoSProfile(depth=1, durability=DurabilityPolicy.VOLATILE, reliability=ReliabilityPolicy.RELIABLE)
    node.create_subscription(String, '/localization/state', lambda msg: receive('localization', msg), qos)
    node.create_subscription(String, '/robot/sensor_health', lambda msg: receive('health', msg), 10)
    node.create_subscription(OccupancyGrid, '/global_costmap/costmap', receive_costmap, qos)
    nav = ActionClient(node, NavigateToPose, '/navigate_to_pose')
    route = None
    if sys.argv[2] == '--route':
        route = (ActionClient(node, NavigateThroughPoses, '/navigate_through_poses')
                 if os.getenv('HCROBOT_ROUTE_MODE', 'drawn').strip().lower() == 'planner'
                 else ActionClient(node, FollowPath, '/follow_path'))
    deadline = time.monotonic() + 4.0
    while time.monotonic() < deadline:
        rclpy.spin_once(node, timeout_sec=0.2)
        localization, loc_at = samples.get('localization', ({}, 0))
        health, health_at = samples.get('health', ({}, 0))
        map_name = localization.get('map')
        if (isinstance(map_name, str) and map_name.strip() and nav.server_is_ready()
                and (route is None or route.server_is_ready())
                and time.monotonic() - samples.get('costmap', float('-inf')) <= 3
                and not readiness_reason(localization, loc_at, health, health_at, map_name, time.monotonic())):
            print('HCROBOT_READY_MAP=' + map_name.strip(), flush=True)
            break
    else:
        raise SystemExit(1)
finally:
    node.destroy_node()
    rclpy.shutdown()
PY
    exit $?
fi
if [[ "${1:-}" == "--check" ]]; then
    python3 - "$SCRIPT_DIR" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
import workflow_executor
print('ROS workflow imports OK; no node or motion started.')
PY
    exit 0
fi
exec python3 "$SCRIPT_DIR/workflow_executor.py" "$@"
