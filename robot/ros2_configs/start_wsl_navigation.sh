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
CLEANED_UP=0

_stop_pid() {
    local pid="$1" timeout_sec="${2:-3}" i=0 max_ticks
    [ -n "$pid" ] || return 0
    kill -0 "$pid" 2>/dev/null || return 0
    kill -TERM "$pid" 2>/dev/null || true
    max_ticks=$((timeout_sec * 10))
    while [ "$i" -lt "$max_ticks" ] && kill -0 "$pid" 2>/dev/null; do
        sleep 0.1
        i=$((i + 1))
    done
    if kill -0 "$pid" 2>/dev/null; then
        kill -KILL "$pid" 2>/dev/null || true
    fi
    wait "$pid" 2>/dev/null || true
}

_port_open() {
    timeout 1 bash -c "echo >/dev/tcp/127.0.0.1/$1" 2>/dev/null
}

_ports_busy() {
    _port_open "$ROSBRIDGE_PORT" || _port_open "$FOXGLOVE_PORT"
}

stop_robot() {
    local attempt
    for attempt in 1 2; do
        timeout 2 python3 "$SCRIPT_DIR/ros2_mqtt_cmd.py" && return 0 || echo "MQTT stop failed" >&2
        sleep 0.1
    done
}

cleanup() {
    [ "$CLEANED_UP" = "1" ] && return 0
    CLEANED_UP=1
    trap - EXIT INT TERM
    _stop_pid "$NAV2_PID" 3
    stop_robot
    if [ -n "$LOC_PID" ] && kill -0 "$LOC_PID" 2>/dev/null; then
        # Background processes under nohup inherit SIG_IGN for SIGINT; send TERM fallback.
        kill -INT "$LOC_PID" 2>/dev/null || true
        _stop_pid "$LOC_PID" 2
    fi
    _stop_pid "$RSP_PID" 2
    _stop_pid "$BRIDGE_PID" 2
    _stop_pid "$FOXGLOVE_PID" 2
    _stop_pid "$LIDAR_PID" 2
    _stop_pid "$ZONE_PID" 2
    pkill -P $$ 2>/dev/null || true
    pkill -f '/[r]osapi/rosapi_node' 2>/dev/null || true
    stop_robot
}

start_zone_filters() {
    local map_name="$(basename "${MAP_YAML%.yaml}")"
    local attempt probe
    for attempt in 1 2; do
        pkill -f "[z]one_filters_launch.py" 2>/dev/null || true
        pkill -f "[c]ostmap_filter_info_server" 2>/dev/null || true
        pkill -f "[l]ifecycle_manager_costmap_filters" 2>/dev/null || true
        ros2 launch "$SCRIPT_DIR/nav2/zone_filters_launch.py" \
          map_name:="$map_name" use_sim_time:=False &
        ZONE_PID=$!
        sleep 1.5
        for probe in $(seq 1 12); do
            if ! kill -0 "$ZONE_PID" 2>/dev/null; then
                break
            fi
            if timeout 4s ros2 service call /lifecycle_manager_costmap_filters/is_active \
                std_srvs/srv/Trigger '{}' 2>/dev/null | grep 'success=True' >/dev/null; then
                return 0
            fi
            sleep 0.5
        done
        echo "Zone filters chua active (lan $attempt): $map_name" >&2
        # Background & jobs under nohup ignore SIGINT (SigIgn); TERM avoids wait deadlock.
        _stop_pid "$ZONE_PID" 3
        pkill -9 -f "[z]one_filters_launch.py|[c]ostmap_filter_info_server|[l]ifecycle_manager_costmap_filters" 2>/dev/null || true
        killall -9 map_server 2>/dev/null || true
        ZONE_PID=""
    done
    echo "ERROR: Khong khoi dong Navigation vi zone filters chua active." >&2
    return 1
}
trap cleanup EXIT INT TERM

echo "=== [0/6] DON STACK MAPPING/NAVIGATION CU ==="
# Serialize overlapping launches and terminate any previous launcher first so
# duplicate Nav2/rosbridge stacks cannot exhaust CycloneDDS participant slots.
exec 9>/tmp/hcrobot-ros2-launcher.lock
flock -w 30 9 || { echo "ERROR: Launcher khac dang chay qua lau." >&2; exit 1; }
kill_other_launchers() {
    local pids=""
    local pid
    if [ -r /tmp/hcrobot-ros2-launcher.pid ]; then
        pid="$(cat /tmp/hcrobot-ros2-launcher.pid 2>/dev/null || true)"
        if [ -n "$pid" ] && [ "$pid" != "$$" ] && [ "$pid" != "$PPID" ]; then
            pids="$pid"
        fi
    fi
    for pid in $(pgrep -u "$UID" -f '[/]start_wsl_(navigation|slam)\.sh' 2>/dev/null || true); do
        if [ "$pid" != "$$" ] && [ "$pid" != "$PPID" ]; then
            pids="$pids $pid"
        fi
    done
    [ -n "${pids// /}" ] || return 0
    kill $pids 2>/dev/null || true
    for _ in 1 2 3 4 5 6; do
        local alive=""
        for pid in $pids; do
            kill -0 "$pid" 2>/dev/null && alive="$alive $pid"
        done
        [ -n "${alive// /}" ] || return 0
        sleep 0.5
    done
    kill -9 $pids 2>/dev/null || true
}
kill_python_ros_node() {
    local pattern="$1"
    local require_port="${2:-0}"
    local matched=""
    local pid
    for pid in $(pgrep -u "$UID" -f "$pattern" 2>/dev/null || true); do
        if ! grep -zFxq "ROS_DOMAIN_ID=$ROS_DOMAIN_ID" "/proc/$pid/environ" 2>/dev/null; then
            continue
        fi
        if [ "$require_port" = "1" ] && ! grep -zFxq "ROSBRIDGE_PORT=$ROSBRIDGE_PORT" "/proc/$pid/environ" 2>/dev/null; then
            continue
        fi
        matched="$matched $pid"
    done
    [ -n "${matched// /}" ] || return 0
    kill $matched 2>/dev/null || true
    for _ in 1 2 3; do
        local alive=""
        for pid in $matched; do
            kill -0 "$pid" 2>/dev/null && alive="$alive $pid"
        done
        [ -n "${alive// /}" ] || return 0
        sleep 0.5
    done
    kill -9 $matched 2>/dev/null || true
}
kill_other_launchers
printf '%s' "$$" > /tmp/hcrobot-ros2-launcher.pid
pkill -f "[f]rontier_explorer.py" 2>/dev/null || true
pkill -INT -f "[l]ocalization_manager.py" 2>/dev/null || true
pkill -TERM -f "[l]ocalization_manager.py" 2>/dev/null || true
pkill -f "[n]avigation_launch.py" 2>/dev/null || true
killall -q rosbridge_websocket foxglove_bridge async_slam_toolbox_node robot_state_publisher \
  map_server amcl controller_server planner_server behavior_server bt_navigator \
  waypoint_follower lifecycle_manager component_container_isolated 2>/dev/null || true
pkill -f "[r]os2 launch rosbridge_server" 2>/dev/null || true
# Both rosbridge_websocket and rosapi_node are hosted by python3 in Jazzy.
# Without killing both, orphans leak DDS participant slots across restarts.
kill_python_ros_node '[/]rosbridge_server/rosbridge_websocket --ros-args' 1
kill_python_ros_node '[/]rosapi/rosapi_node --ros-args' 0
pkill -f "[r]os2 launch foxglove_bridge" 2>/dev/null || true
pkill -f '/[r]osapi/rosapi_node' 2>/dev/null || true
pkill -f "lidar_ws_to_ros2.py" 2>/dev/null || true
pkill -f "[z]one_filters_launch.py" 2>/dev/null || true
pkill -f "costmap_filter_info_server" 2>/dev/null || true
pkill -f "lifecycle_manager_costmap_filters" 2>/dev/null || true
pkill -f "_ros2_daemon" 2>/dev/null || true
sleep 0.8
# Escalate to SIGKILL for wedged C++/DDS nodes and clear stale SHM locks.
killall -9 rosbridge_websocket foxglove_bridge async_slam_toolbox_node robot_state_publisher \
  map_server amcl controller_server planner_server behavior_server bt_navigator \
  waypoint_follower lifecycle_manager component_container_isolated 2>/dev/null || true
pkill -9 -f '[f]rontier_explorer.py|[l]ocalization_manager.py|[n]avigation_launch.py|[z]one_filters_launch.py|[l]idar_ws_to_ros2.py|[c]ostmap_filter_info_server|[l]ifecycle_manager_costmap_filters|/[r]os2 launch (rosbridge_server|foxglove_bridge)|/[r]osapi/rosapi_node|/[r]osbridge_websocket|_ros2_daemon' 2>/dev/null || true
fuser -k -9 "${ROSBRIDGE_PORT}/tcp" "${FOXGLOVE_PORT}/tcp" 2>/dev/null || true
rm -f /dev/shm/fastrtps_* /dev/shm/sem.fastrtps_* 2>/dev/null || true
for _wait_port in $(seq 1 30); do
    _ports_busy || break
    sleep 0.1
done
stop_robot || true
sleep 0.3
flock -u 9
exec 9>&-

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
HCROBOT_NAV_TURN_PWM="${HCROBOT_NAV_TURN_PWM:-40}" \
HCROBOT_TURN_PULSE_ON_SEC="${HCROBOT_TURN_PULSE_ON_SEC:-0.25}" \
HCROBOT_NAV_TURN_PULSE_ON_SEC="${HCROBOT_NAV_TURN_PULSE_ON_SEC:-0.20}" \
HCROBOT_TURN_PULSE_OFF_SEC="${HCROBOT_TURN_PULSE_OFF_SEC:-0.50}" \
HCROBOT_NAV_TURN_PULSE_OFF_SEC="${HCROBOT_NAV_TURN_PULSE_OFF_SEC:-0.65}" \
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
HCROBOT_LOC_LOST_SEC="${HCROBOT_LOC_LOST_SEC:-2.5}" \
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

if [ -n "${HCROBOT_READY_TOKEN:-}" ]; then
    printf '%s' "$HCROBOT_READY_TOKEN" > /tmp/hcrobot-runtime-ready
fi

echo "=== [6/6] NAVIGATION READY ==="
echo " Static map: $MAP_YAML"
echo " /map       : map_server (read-only)"
echo " /amcl_pose : robot localization"
echo " /localization/state : UNLOCALIZED/LOCALIZING/LOCALIZED/LOST - chi LOCALIZED moi nhan goal"
echo " /scan      : AMCL + obstacle layers + Foxglove"
echo " /cmd_vel   : Nav2 -> Pi 5 motor bridge"
echo " Foxglove   : ws://127.0.0.1:$FOXGLOVE_PORT"
echo " Slam Toolbox KHONG chay trong mode nay."

# Keep supervising bridges while Nav2 + LiDAR stay alive: if rosbridge_websocket
# or foxglove_bridge dies mid-workflow, restart only that bridge without touching Nav2.
BRIDGE_DOWN_TICKS=0
FOXGLOVE_DOWN_TICKS=0
while [ "$CLEANED_UP" = "0" ]; do
    if ! kill -0 "$NAV2_PID" 2>/dev/null || ! kill -0 "$LIDAR_PID" 2>/dev/null || ! kill -0 "$RSP_PID" 2>/dev/null; then
        echo "WARNING: Tien trinh loi (Nav2/LiDAR/RSP) da dung; ket thuc stack Navigation." >&2
        break
    fi
    if _port_open "$ROSBRIDGE_PORT"; then
        BRIDGE_DOWN_TICKS=0
    else
        BRIDGE_DOWN_TICKS=$((BRIDGE_DOWN_TICKS + 1))
        if ! kill -0 "$BRIDGE_PID" 2>/dev/null || [ "$BRIDGE_DOWN_TICKS" -ge 3 ]; then
            echo "WARNING: Rosbridge :$ROSBRIDGE_PORT mat ket noi trong luc chay; tu khoi dong lai..." >&2
            _stop_pid "$BRIDGE_PID" 2
            kill_python_ros_node '[/]rosbridge_server/rosbridge_websocket --ros-args' 1
            kill_python_ros_node '[/]rosapi/rosapi_node --ros-args' 0
            ros2 launch rosbridge_server rosbridge_websocket_launch.xml port:="$ROSBRIDGE_PORT" &
            BRIDGE_PID=$!
            BRIDGE_DOWN_TICKS=0
        fi
    fi
    if _port_open "$FOXGLOVE_PORT"; then
        FOXGLOVE_DOWN_TICKS=0
    else
        FOXGLOVE_DOWN_TICKS=$((FOXGLOVE_DOWN_TICKS + 1))
        if ! kill -0 "$FOXGLOVE_PID" 2>/dev/null || [ "$FOXGLOVE_DOWN_TICKS" -ge 3 ]; then
            echo "WARNING: Foxglove :$FOXGLOVE_PORT mat ket noi trong luc chay; tu khoi dong lai..." >&2
            _stop_pid "$FOXGLOVE_PID" 2
            ros2 launch foxglove_bridge foxglove_bridge_launch.xml \
              port:="$FOXGLOVE_PORT" address:=0.0.0.0 use_sim_time:=False &
            FOXGLOVE_PID=$!
            FOXGLOVE_DOWN_TICKS=0
        fi
    fi
    sleep 2 &
    wait $! || true
done
