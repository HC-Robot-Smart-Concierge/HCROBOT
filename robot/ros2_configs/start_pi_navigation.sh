#!/bin/bash
# Run the unpacked Pi navigation release, never the laptop launcher.
set -eo pipefail
source /opt/ros/jazzy/setup.bash
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
sha256sum --quiet -c checksums
read -r HCROBOT_MAP_NAME < map.name
read -r HCROBOT_MAP_VERSION < map.version
read -r HCROBOT_PI_NAV_MODE < config/pi-nav.mode
case "$HCROBOT_PI_NAV_MODE" in
    endpoint|endpoint-route) ;;
    *) echo "Invalid Pi navigation mode" >&2; exit 1 ;;
esac
export HCROBOT_PI_NAV_MODE
HCROBOT_MAP_DIR="$ROOT/maps"
selected=$(python3 "$ROOT/ros2_configs/pi_maps.py")
if [[ -n "$selected" ]]; then
    mapfile -t choice <<< "$selected"
    HCROBOT_MAP_NAME="${choice[0]}"
    HCROBOT_MAP_VERSION="${choice[1]}"
    HCROBOT_MAP_DIR="${choice[2]}"
fi
export HCROBOT_MAP_NAME HCROBOT_MAP_VERSION HCROBOT_MAP_DIR
export HCROBOT_MODE=NAVIGATION HCROBOT_PI_NAV=1 HCROBOT_ROS2_MQTT_CMD=1
export PI5_IP=127.0.0.1 MQTT_BROKER_HOST=127.0.0.1
export HCROBOT_ALLOW_CMD_VEL_ODOM=0 HCROBOT_ALLOW_LIDAR_ODOM_FALLBACK=0
export HCROBOT_CMD_VEL_MODE=straight HCROBOT_NAV_MAX_LINEAR_SPEED=0.20
export HCROBOT_DIFF_MAX_PWM="${HCROBOT_DIFF_MAX_PWM:-57}"
export HCROBOT_NAV_TURN_PWM="${HCROBOT_NAV_TURN_PWM:-42}"
export HCROBOT_NAV_TURN_PULSE_ON_SEC=0.30 HCROBOT_NAV_TURN_PULSE_OFF_SEC=0.45
export HCROBOT_SCAN_MAX_TURN_DPS=15
# Ignore the old laptop DDS profile, including its hard-coded Tailscale interface.
unset CYCLONEDDS_URI ROS_LOCALHOST_ONLY ROS_STATIC_PEERS FASTRTPS_DEFAULT_PROFILES_FILE
export RMW_IMPLEMENTATION=rmw_fastrtps_cpp ROS_DOMAIN_ID=42 ROS_AUTOMATIC_DISCOVERY_RANGE=LOCALHOST
: "${MQTT_USERNAME:?Set the local Nav2 broker account}"
: "${MQTT_PASSWORD:?Set the local Nav2 broker password}"
python3 -c 'import paho.mqtt.client, websockets, numpy, rclpy, slam_toolbox.srv, nav2_msgs.action'
exec 9>"$HOME/.hcrobot_pi_nav.lock"
flock -n 9 || { echo "Pi Nav2 is already running" >&2; exit 1; }
cfg="$ROOT/ros2_configs"
pids=()
cleanup() {
    trap - EXIT INT TERM
    for pid in "${pids[@]}"; do kill -INT "$pid" 2>/dev/null || true; done
    wait || true
}
trap cleanup EXIT
trap 'exit 1' INT TERM

ros2 launch "$cfg/nav2/zone_filters_launch.py" map_name:="$HCROBOT_MAP_NAME" use_sim_time:=False &
pids+=("$!")
ros2 run robot_state_publisher robot_state_publisher "$ROOT/description/robot.urdf" &
pids+=("$!")
python3 "$cfg/lidar_ws_to_ros2.py" &
pids+=("$!")
python3 "$cfg/localization_manager.py" --ros-args -p map_name:="$HCROBOT_MAP_NAME" \
    -p pose_dir:="$HOME/.local/state/hcrobot/poses/$HCROBOT_MAP_VERSION" -p auto_active_motion:=false &
pids+=("$!")
ros2 launch "$cfg/nav2/navigation_launch.py" map:="$HCROBOT_MAP_DIR/$HCROBOT_MAP_NAME.yaml" \
    params_file:="$cfg/nav2/nav2_params.yaml" use_sim_time:=False autostart:=True &
pids+=("$!")
wait -n
exit 1
