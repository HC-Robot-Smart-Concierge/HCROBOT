#!/bin/bash
set -e

source /opt/ros/jazzy/setup.bash
export ROS_DOMAIN_ID=0

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/bridge_ports.sh"
python3 -c "import paho.mqtt.client" || { echo "WSL: missing python3-paho-mqtt" >&2; exit 1; }
MAPS_DIR="$(cd "$SCRIPT_DIR/../maps" && pwd)"
MAP_INPUT="${1:-MAP_MAIN}"

if [ -f "$MAP_INPUT" ]; then
    MAP_YAML="$(realpath "$MAP_INPUT")"
else
    MAP_NAME="${MAP_INPUT%.yaml}"
    MAP_YAML="$MAPS_DIR/$MAP_NAME.yaml"
    if [[ "${MAP_NAME,,}" == map_main ]]; then
        # Use the on-disk ID reported by the map API, including on Windows mounts.
        for candidate in "$MAPS_DIR"/[Mm][Aa][Pp]_[Mm][Aa][Ii][Nn].yaml; do
            [ -f "$candidate" ] || continue
            MAP_YAML="$candidate"
            if [ "${candidate##*/}" = "$MAP_NAME.yaml" ]; then
                break
            fi
        done
    fi
fi

if [ ! -f "$MAP_YAML" ]; then
    echo "ERROR: Khong tim thay static map: $MAP_YAML" >&2
    echo "Hay quet va luu map truoc bang save_ros2_map.sh <ten_map>." >&2
    exit 2
fi

RSP_PID=""; BRIDGE_PID=""; FOXGLOVE_PID=""; LIDAR_PID=""; NAV2_PID=""; ZONE_PID=""; LOC_PID=""
stop_robot() {
    for _ in 1 2 3; do
        timeout 3 python3 "$SCRIPT_DIR/ros2_mqtt_cmd.py" || echo "MQTT stop failed" >&2
        sleep 0.1
    done
}
cleanup() {
    kill $NAV2_PID 2>/dev/null || true
    stop_robot
    kill -INT $LOC_PID 2>/dev/null || true   # INT: manager luu vi tri cuoi truoc khi thoat
    kill $RSP_PID $BRIDGE_PID $FOXGLOVE_PID $LIDAR_PID $ZONE_PID 2>/dev/null || true
    stop_robot
}

start_zone_filters() {
    local map_name="$(basename "${MAP_YAML%.yaml}")"
    local attempt probe
    for attempt in 1 2; do
        ros2 launch "$SCRIPT_DIR/nav2/zone_filters_launch.py" \
          map_name:="$map_name" use_sim_time:=False &
        ZONE_PID=$!
        sleep 1
        for probe in 1 2; do
            if timeout 4s ros2 service call /lifecycle_manager_costmap_filters/is_active \
                std_srvs/srv/Trigger '{}' | grep 'success=True' >/dev/null; then
                return 0
            fi
            sleep 0.5
        done
        echo "Zone filters chua active (lan $attempt): $map_name" >&2
        kill -INT "$ZONE_PID" 2>/dev/null || true
        wait "$ZONE_PID" 2>/dev/null || true
        ZONE_PID=""
    done
    echo "ERROR: Khong khoi dong Navigation vi zone filters chua active." >&2
    return 1
}
trap cleanup EXIT INT TERM

echo "=== [0/6] DON STACK MAPPING/NAVIGATION CU ==="
pkill -f "[f]rontier_explorer.py" 2>/dev/null || true
pkill -INT -f "[l]ocalization_manager.py" 2>/dev/null || true
pkill -f "[n]avigation_launch.py" 2>/dev/null || true
stop_robot
killall -q rosbridge_websocket foxglove_bridge async_slam_toolbox_node robot_state_publisher \
  map_server amcl controller_server planner_server behavior_server bt_navigator \
  waypoint_follower lifecycle_manager component_container_isolated 2>/dev/null || true
pkill -f "[r]os2 launch rosbridge_server" 2>/dev/null || true
# The Jazzy websocket executable is hosted by python3. Orphans otherwise
# survive killall and each restart leaves another server retrying the same port.
for pid in $(pgrep -u "$UID" -f '[/]rosbridge_server/rosbridge_websocket --ros-args'); do
    if grep -zFxq "ROSBRIDGE_PORT=$ROSBRIDGE_PORT" "/proc/$pid/environ" 2>/dev/null &&
       grep -zFxq "ROS_DOMAIN_ID=$ROS_DOMAIN_ID" "/proc/$pid/environ" 2>/dev/null; then
        kill "$pid" 2>/dev/null || true
    fi
done
pkill -f "[r]os2 launch foxglove_bridge" 2>/dev/null || true
pkill -f "lidar_ws_to_ros2.py" 2>/dev/null || true
pkill -f "[z]one_filters_launch.py" 2>/dev/null || true
pkill -f "costmap_filter_info_server" 2>/dev/null || true
pkill -f "lifecycle_manager_costmap_filters" 2>/dev/null || true
sleep 1

echo "=== NAP VUNG CAM VA VUNG GIAM TOC ==="
# Chờ các mask server active trước khi mở Navigation. Thử lại nếu DDS
# làm mất phản hồi lifecycle lúc khởi động.
start_zone_filters

echo "=== [1/6] ROBOT STATE PUBLISHER ==="
URDF_PATH="$SCRIPT_DIR/../description/robot.urdf"
ros2 run robot_state_publisher robot_state_publisher "$URDF_PATH" &
RSP_PID=$!
sleep 1

echo "=== [2/6] ROSBRIDGE :$ROSBRIDGE_PORT ==="
ros2 launch rosbridge_server rosbridge_websocket_launch.xml port:="$ROSBRIDGE_PORT" &
BRIDGE_PID=$!
sleep 2

echo "=== [3/6] FOXGLOVE BRIDGE :$FOXGLOVE_PORT ==="
ros2 launch foxglove_bridge foxglove_bridge_launch.xml \
  port:="$FOXGLOVE_PORT" address:=0.0.0.0 use_sim_time:=False &
FOXGLOVE_PID=$!
sleep 2

echo "=== [4/6] LIDAR + ENCODER/IMU ODOM BRIDGE ==="
# Xe that chi chay duoc xoay tai cho hoac di thang (cung PWM thap kieu drive:0:22 khong
# lan) -> doi lenh Nav2 thanh xoay/di thang, giong che do tu quet (xem diff_drive.py).
# Scan khong deskew tung tia: cat xung xoay de AMCL/costmap co vong quet dung yen,
# bo cac vong thu trong luc gyro quay nhanh (giong mapping).
# map_cdx2: sau reboot Pi nhan lenh left/right o PWM 75, gyro dat 218 do/s.
# Tu hanh gioi han 0.15 m/s (~43 PWM) va nghi giua cac xung de lay scan moi.
# FollowPath: chi rut ngan nghi khi quay cung chieu, gyro dung va scan moi khop ban do.
# Dat HCROBOT_NAV_TURN_REPEAT_REST_SEC=0 de luon dung khoang nghi thuong.
# Tran chung 57 giu nguyen cho lai tay. PWM khong phai toc do do thuc te.
HCROBOT_MODE=NAVIGATION \
HCROBOT_DIFF_MPS_PER_PCT="${HCROBOT_DIFF_MPS_PER_PCT:-0.0035}" \
HCROBOT_DIFF_MAX_PWM="${HCROBOT_DIFF_MAX_PWM:-57}" \
HCROBOT_NAV_MAX_LINEAR_SPEED="${HCROBOT_NAV_MAX_LINEAR_SPEED:-0.15}" \
HCROBOT_CMD_VEL_MODE="${HCROBOT_CMD_VEL_MODE:-straight}" \
HCROBOT_TELEOP_TURN_PWM="${HCROBOT_TELEOP_TURN_PWM:-40}" \
HCROBOT_NAV_TURN_PWM="${HCROBOT_NAV_TURN_PWM:-34}" \
HCROBOT_TURN_PULSE_ON_SEC="${HCROBOT_TURN_PULSE_ON_SEC:-0.25}" \
HCROBOT_NAV_TURN_PULSE_ON_SEC="${HCROBOT_NAV_TURN_PULSE_ON_SEC:-0.10}" \
HCROBOT_TURN_PULSE_OFF_SEC="${HCROBOT_TURN_PULSE_OFF_SEC:-0.50}" \
HCROBOT_NAV_TURN_PULSE_OFF_SEC="${HCROBOT_NAV_TURN_PULSE_OFF_SEC:-0.90}" \
HCROBOT_NAV_TURN_REPEAT_REST_SEC="${HCROBOT_NAV_TURN_REPEAT_REST_SEC:-0.50}" \
HCROBOT_SCAN_MAX_TURN_DPS="${HCROBOT_SCAN_MAX_TURN_DPS:-15}" \
HCROBOT_ENCODER_EXCLUDE="${HCROBOT_ENCODER_EXCLUDE-m1,m3}" \
HCROBOT_MAP_DIR="$MAPS_DIR" \
python3 "$SCRIPT_DIR/lidar_ws_to_ros2.py" &
LIDAR_PID=$!
sleep 2

echo "=== [4c/6] LOCALIZATION MANAGER (KHOA TU HANH TOI KHI LIDAR KHOP BAN DO) ==="
# Chay TRUOC Nav2: AMCL vua active la thu ngay vi tri luu lan truoc (robot/maps/last_pose/)
# va xac minh bang LiDAR. Trang thai: /localization/state - Web hien thi.
HCROBOT_LOC_LOST_SEC="${HCROBOT_LOC_LOST_SEC:-1.5}" \
python3 "$SCRIPT_DIR/localization_manager.py" --ros-args \
  -p map_name:="$(basename "${MAP_YAML%.yaml}")" &
LOC_PID=$!

echo "=== [5/6] MAP SERVER + AMCL + NAV2 ==="
ros2 launch "$SCRIPT_DIR/nav2/navigation_launch.py" \
  map:="$MAP_YAML" \
  params_file:="$SCRIPT_DIR/nav2/nav2_params.yaml" \
  use_sim_time:=False \
  autostart:=True &
NAV2_PID=$!

echo "=== [6/6] NAVIGATION READY ==="
echo " Static map: $MAP_YAML"
echo " /map       : map_server (read-only)"
echo " /amcl_pose : robot localization"
echo " /localization/state : UNLOCALIZED/LOCALIZING/LOCALIZED/LOST - chi LOCALIZED moi nhan goal"
echo " /scan      : AMCL + obstacle layers + Foxglove"
echo " /cmd_vel   : Nav2 -> Pi 5 motor bridge"
echo " Foxglove   : ws://127.0.0.1:$FOXGLOVE_PORT"
echo " Slam Toolbox KHONG chay trong mode nay."

wait $RSP_PID $BRIDGE_PID $FOXGLOVE_PID $LIDAR_PID $NAV2_PID
