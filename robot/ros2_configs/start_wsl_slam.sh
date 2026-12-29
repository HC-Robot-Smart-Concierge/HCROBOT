#!/bin/bash
# Quet map bang XE THAT (Pi 5 phai dang chay: sudo python3 main.py).
#
#   bash robot/ros2_configs/start_wsl_slam.sh                       # lai tay (WASD / Web / Foxglove)
#   EXPLORE=1 bash robot/ros2_configs/start_wsl_slam.sh             # XE TU DI quet het map (Nav2 + frontier)
#   EXPLORE=1 EXPLORE_SAVE=phong_khach bash ...                     # ten map tu luu khi quet xong
#   PI5_IP=192.168.1.50 bash ...                                    # IP Pi (mac dinh Tailscale 100.93.152.7)
#
# EXPLORE=1: XE THAT SE TU CHAY. Ctrl+C trong terminal nay de dung; Pi tu ngat motor
# sau 1 s mat lenh (mac dinh) (watchdog) va cam bien sieu am tren Pi van chan va cham.
set -e

source /opt/ros/jazzy/setup.bash
export ROS_DOMAIN_ID=0

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/bridge_ports.sh"
python3 -c "import paho.mqtt.client" || { echo "WSL: missing python3-paho-mqtt" >&2; exit 1; }
EXPLORE="${EXPLORE:-0}"
# The backend can cancel while this launcher waits for sensors, /map or the countdown.
EXPLORE_REQUEST="$SCRIPT_DIR/../../output/runtime/explore-request"
explore_requested() {
  [ -r "$EXPLORE_REQUEST" ] && [ "$(cat "$EXPLORE_REQUEST")" = "$HCROBOT_EXPLORE_ID" ]
}
if [ "$EXPLORE" = "1" ]; then
  if [ -z "${HCROBOT_EXPLORE_ID:-}" ]; then
    # Direct CLI launch. Use a new ID so a prior countdown cannot resume.
    HCROBOT_EXPLORE_ID="cli-$$-$RANDOM"
    mkdir -p "$(dirname "$EXPLORE_REQUEST")"
    printf '%s' "$HCROBOT_EXPLORE_ID" > "$EXPLORE_REQUEST"
  fi
  explore_requested || { echo "Da huy tu quet."; exit 0; }
  # Tu quet xe that di thang cham dung bang lai tay (30% PWM, ~0.105 m/s) va xoay nhip ngan
  # (34%, ON 0.14s / OFF 0.85s) de LiDAR kip thu vong tinh sach cho SLAM Toolbox khop tuong muot.
  # Lai tay (EXPLORE=0 hoac /cmd_vel_manual) van giu nguyen toc do cu (30% thang, 38% xoay).
  DEFAULT_CMD_VEL_MODE=straight
  DEFAULT_STRAIGHT_MIN_PWM=28
  DEFAULT_DIFF_MAX_PWM=30
  DEFAULT_NAV_MAX_LINEAR_SPEED=0.105
  DEFAULT_NAV_TURN_PWM=34
  DEFAULT_NAV_TURN_PULSE_ON_SEC=0.14
  DEFAULT_NAV_TURN_PULSE_OFF_SEC=0.85
  DEFAULT_SCAN_MAX_TURN_DPS=10
else
  DEFAULT_CMD_VEL_MODE=discrete
  DEFAULT_STRAIGHT_MIN_PWM=30
  DEFAULT_DIFF_MAX_PWM=43
  DEFAULT_NAV_MAX_LINEAR_SPEED=0.15
  DEFAULT_NAV_TURN_PWM=38
  DEFAULT_NAV_TURN_PULSE_ON_SEC=0.20
  DEFAULT_NAV_TURN_PULSE_OFF_SEC=0.50
  DEFAULT_SCAN_MAX_TURN_DPS=15
fi

echo "=== [0/5] DON DEP CAC TIEN TRINH CU (NEU CO) ==="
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
killall -q rosbridge_websocket foxglove_bridge async_slam_toolbox_node robot_state_publisher \
  map_server amcl controller_server planner_server behavior_server bt_navigator \
  waypoint_follower lifecycle_manager component_container_isolated 2>/dev/null || true
pkill -f "[r]os2 launch rosbridge_server" 2>/dev/null || true
kill_python_ros_node '[/]rosbridge_server/rosbridge_websocket --ros-args' 1
kill_python_ros_node '[/]rosapi/rosapi_node --ros-args' 0
pkill -f "[r]os2 launch foxglove_bridge" 2>/dev/null || true
pkill -f '/[r]osapi/rosapi_node' 2>/dev/null || true
pkill -f "lidar_ws_to_ros2.py" 2>/dev/null || true
pkill -f "static_transform_publisher" 2>/dev/null || true
pkill -f "async_slam_toolbox_node" 2>/dev/null || true
pkill -f "frontier_explorer.py" 2>/dev/null || true
# Gac cong dinh vi cua che do Navigation con sot se HUY moi goal cua bo tu quet => tat.
pkill -INT -f "[l]ocalization_manager.py" 2>/dev/null || true
pkill -TERM -f "[l]ocalization_manager.py" 2>/dev/null || true
pkill -f "[n]avigation_launch.py" 2>/dev/null || true
pkill -f "[z]one_filters_launch.py" 2>/dev/null || true
pkill -f "costmap_filter_info_server" 2>/dev/null || true
pkill -f "lifecycle_manager_costmap_filters" 2>/dev/null || true
pkill -f "_ros2_daemon" 2>/dev/null || true
sleep 0.8
killall -9 rosbridge_websocket foxglove_bridge async_slam_toolbox_node robot_state_publisher \
  map_server amcl controller_server planner_server behavior_server bt_navigator \
  waypoint_follower lifecycle_manager component_container_isolated 2>/dev/null || true
pkill -9 -f '[f]rontier_explorer.py|[l]ocalization_manager.py|[n]avigation_launch.py|[z]one_filters_launch.py|[l]idar_ws_to_ros2.py|[c]ostmap_filter_info_server|[l]ifecycle_manager_costmap_filters|/[r]os2 launch (rosbridge_server|foxglove_bridge)|/[r]osapi/rosapi_node|/[r]osbridge_websocket|_ros2_daemon' 2>/dev/null || true
fuser -k -9 "${ROSBRIDGE_PORT}/tcp" "${FOXGLOVE_PORT}/tcp" 2>/dev/null || true
rm -f /dev/shm/fastrtps_* /dev/shm/sem.fastrtps_* 2>/dev/null || true
for _wait_port in $(seq 1 30); do
    timeout 1 bash -c "echo >/dev/tcp/127.0.0.1/$ROSBRIDGE_PORT" 2>/dev/null \
      || timeout 1 bash -c "echo >/dev/tcp/127.0.0.1/$FOXGLOVE_PORT" 2>/dev/null \
      || break
    sleep 0.1
done
sleep 0.3
flock -u 9
exec 9>&-

echo "=== [1/5] KHOI DONG ROBOT STATE PUBLISHER (URDF 3D Model & TF Tree) ==="
URDF_PATH="$SCRIPT_DIR/../description/robot.urdf"
ros2 run robot_state_publisher robot_state_publisher "$URDF_PATH" &
RSP_PID=$!
sleep 1

echo "=== [2/5] KHOI DONG ROSBRIDGE WEBSOCKET SERVER (Port $ROSBRIDGE_PORT) ==="
ros2 launch rosbridge_server rosbridge_websocket_launch.xml port:="$ROSBRIDGE_PORT" &
BRIDGE_PID=$!
sleep 2

echo "=== [3/5] KHOI DONG FOXGLOVE BRIDGE (Port $FOXGLOVE_PORT) ==="
ros2 launch foxglove_bridge foxglove_bridge_launch.xml \
  port:="$FOXGLOVE_PORT" address:=0.0.0.0 use_sim_time:=False &
FOXGLOVE_PID=$!
sleep 2

if [ -n "${HCROBOT_READY_TOKEN:-}" ]; then
  printf '%s' "$HCROBOT_READY_TOKEN" > /tmp/hcrobot-runtime-ready
fi

echo "=== [4/5] KHOI DONG LIDAR BRIDGE (Pi 5 WS -> ROS 2 /scan & TF) ==="
HCROBOT_MODE=MAPPING \
HCROBOT_AUTO_EXPLORE="$EXPLORE" \
HCROBOT_DIFF_MPS_PER_PCT="${HCROBOT_DIFF_MPS_PER_PCT:-0.0035}" \
HCROBOT_STRAIGHT_MIN_PWM="${HCROBOT_STRAIGHT_MIN_PWM:-$DEFAULT_STRAIGHT_MIN_PWM}" \
HCROBOT_DIFF_MAX_PWM="${HCROBOT_DIFF_MAX_PWM:-$DEFAULT_DIFF_MAX_PWM}" \
HCROBOT_NAV_MAX_LINEAR_SPEED="${HCROBOT_NAV_MAX_LINEAR_SPEED:-$DEFAULT_NAV_MAX_LINEAR_SPEED}" \
HCROBOT_TELEOP_PWM=30 \
HCROBOT_TELEOP_TURN_PWM=38 \
HCROBOT_NAV_TURN_PWM="${HCROBOT_NAV_TURN_PWM:-$DEFAULT_NAV_TURN_PWM}" \
HCROBOT_TURN_PULSE_ON_SEC=0.20 \
HCROBOT_TURN_PULSE_OFF_SEC=0.50 \
HCROBOT_NAV_TURN_PULSE_ON_SEC="${HCROBOT_NAV_TURN_PULSE_ON_SEC:-$DEFAULT_NAV_TURN_PULSE_ON_SEC}" \
HCROBOT_NAV_TURN_PULSE_OFF_SEC="${HCROBOT_NAV_TURN_PULSE_OFF_SEC:-$DEFAULT_NAV_TURN_PULSE_OFF_SEC}" \
HCROBOT_SCAN_MAX_TURN_DPS="${HCROBOT_SCAN_MAX_TURN_DPS:-$DEFAULT_SCAN_MAX_TURN_DPS}" \
HCROBOT_ENCODER_EXCLUDE="${HCROBOT_ENCODER_EXCLUDE-m1,m3}" \
HCROBOT_CMD_VEL_MODE="${HCROBOT_CMD_VEL_MODE:-$DEFAULT_CMD_VEL_MODE}" \
HCROBOT_MAP_DIR="$SCRIPT_DIR/../maps" \
python3 "$SCRIPT_DIR/lidar_ws_to_ros2.py" &
LIDAR_PID=$!
sleep 2

echo "=== [5/5] KHOI DONG SLAM TOOLBOX ONLINE ASYNC ==="
# Drive lifecycle transitions explicitly. The launch autostart can miss the
# configuring -> inactive event, leaving SLAM inactive and Nav2 without /map.
ros2 launch slam_toolbox online_async_launch.py autostart:=False use_sim_time:=False slam_params_file:="$SCRIPT_DIR/slam_toolbox_params.yaml" &
SLAM_PID=$!

SLAM_READY=0
if python3 "$SCRIPT_DIR/slam_lifecycle_ready.py" /slam_toolbox 25; then
  SLAM_READY=1
fi
if [ "$SLAM_READY" != "1" ]; then
  echo "!!! SLAM chua active -> khong bat tu hanh. Xem log /slam_toolbox."
fi

NAV_PID=""; EXPLORE_PID=""
if [ "$EXPLORE" = "1" ] && [ "$SLAM_READY" = "1" ] && explore_requested; then
  echo "=== [6/6] TU KHAM PHA: kiem tra cam bien truoc khi cho xe chay ==="
  # Chi cho xe tu chay khi Pi da ket noi, LiDAR co du lieu va co encoder. Khong dat
  # trong 60 s thi bo qua che do tu chay (xe dung yen, SLAM van chay de lai tay).
  READY=0
  for _ in $(seq 1 30); do
    explore_requested || break
    # --full-length: ros2 topic echo MAC DINH CAT chuoi o 128 ky tu. JSON suc khoe dai ~550 ky tu
    # nen "lidar_live" nam o phan bi cat => truoc day script khong bao gio thay LiDAR san sang
    # va xe khong bao gio tu chay (09/11). Phan tich JSON thay vi grep chuoi.
    HEALTH="$(timeout 4 ros2 topic echo --no-daemon --once --full-length /robot/sensor_health std_msgs/msg/String 2>/dev/null || true)"
    # Fast DDS in loi ("RTPS_TRANSPORT_SHM Error ... open_and_lock_file failed", co ma mau ANSI)
    # ra STDOUT, truoc dong "data:" => YAML ca khoi hong, ca 30 lan deu WAIT va xe KHONG BAO GIO
    # tu chay du Pi/LiDAR/encoder deu OK (19/11). Chi phan tich tu dong "data:" tro di.
    VERDICT="$(printf '%s' "$HEALTH" | python3 -c '
import json, sys, yaml
lines = sys.stdin.read().splitlines()
try:
    start = next(i for i, line in enumerate(lines) if line.startswith("data:"))
    block = []
    for line in lines[start:]:
        if line.strip() == "---":
            break
        block.append(line)
    d = json.loads(yaml.safe_load("\n".join(block))["data"])
except Exception:
    print("WAIT chua nhan /robot/sensor_health tu bridge"); sys.exit()
reasons = d.get("reasons") or []
ok = d.get("pi_ws_connected") is True and d.get("lidar_live") is True and "NO_ENCODER_TELEMETRY" not in reasons
print(("READY " if ok else "WAIT ") + (", ".join(reasons) or "-"))
' 2>/dev/null || echo "WAIT khong doc duoc /robot/sensor_health")"
    if [ "${VERDICT%% *}" = "READY" ]; then
      READY=1; break
    fi
    echo "   ...cho Pi/LiDAR/encoder: ${VERDICT#* }"
    sleep 1
  done
  if [ "$READY" != "1" ]; then
    echo "!!! Cam bien CHUA SAN SANG sau 60 s -> KHONG cho xe tu chay."
    echo "    Kiem tra Pi (sudo python3 main.py), PI5_IP, LiDAR. SLAM van chay de lai tay."
  else
    # Sensor health alone does not guarantee that SLAM has published a map.
    # Starting Nav2 too early makes planner_server activation time out forever.
    echo ">> Cho ban do dau tien tu SLAM..."
    if ! timeout 30 ros2 topic echo --no-daemon --once /map nav_msgs/msg/OccupancyGrid \
        --field info --qos-durability transient_local >/dev/null; then
      echo "!!! Khong nhan /map tu SLAM -> KHONG cho xe tu chay. Kiem tra SLAM/TF."
      READY=0
    fi
  fi
  if [ "$READY" = "1" ] && explore_requested; then
    echo ">> Cam bien OK. Bat Nav2 (dung map cua SLAM, khong AMCL)..."
    ros2 launch "$SCRIPT_DIR/nav2/navigation_launch.py" slam:=true use_sim_time:=False \
      params_file:="$SCRIPT_DIR/nav2/nav2_params.yaml" autostart:=True &
    NAV_PID=$!
    sleep 8
    echo "!!! XE THAT SE TU CHAY SAU 10 GIAY. Dung xa xe ra. Ctrl+C de huy/dung bat ky luc nao."
    for i in 10 9 8 7 6 5 4 3 2 1; do
      explore_requested && kill -0 "$NAV_PID" 2>/dev/null || break
      echo "   $i..."
      sleep 1
    done
    if explore_requested && kill -0 "$NAV_PID" 2>/dev/null; then
      # EXPLORE_SAVE khong dat -> ten tu dong; dat rong (EXPLORE_SAVE=, Web) -> quet xong KHONG tu
      # luu, Web hoi ten roi luu. Khong truyen "-p save_map_name:=" rong: rcl khong parse duoc gia
      # tri rong => explorer chet ngay luc khoi dong, xe khong bao gio tu chay.
      EXPLORE_SAVE_NAME="${EXPLORE_SAVE-auto_map_$(date +%Y_%m_%d_%H%M)}"
      EXPLORE_ARGS=()
      if [ -n "$EXPLORE_SAVE_NAME" ]; then
        EXPLORE_ARGS=(--ros-args -p "save_map_name:=$EXPLORE_SAVE_NAME")
      fi
      python3 "$SCRIPT_DIR/frontier_explorer.py" "${EXPLORE_ARGS[@]}" &
      EXPLORE_PID=$!
    else
      echo "Da huy tu quet hoac Nav2 da dung."
      kill "$NAV_PID" 2>/dev/null || true
      NAV_PID=""
    fi
  fi
fi

echo "=========================================================="
echo " HE THONG SLAM DANG HOAT DONG TREN LAPTOP WSL2!"
echo "   - Robot Model: Load URDF tu robot/description/robot.urdf"
echo "   - Topic /scan dang nhan tia tu Pi 5 qua Tailscale"
echo "   - SLAM Toolbox dang dung Occupancy Grid Map tren /map"
echo "   - MODE=MAPPING: chi dung de tao map mot lan"
echo "   - Rosbridge WebSocket mo tai ws://127.0.0.1:$ROSBRIDGE_PORT cho Web Admin"
echo "   - Foxglove WebSocket mo tai ws://127.0.0.1:$FOXGLOVE_PORT cho map realtime"
echo "=========================================================="

if [ -n "$EXPLORE_PID" ]; then
  echo "   - EXPLORE=1: XE DANG TU CHAY quet map. Ctrl+C de DUNG XE."
fi

# Tat explorer + Nav2 TRUOC (ngung phat /cmd_vel), GUI THANG "stop" sang Pi (MQTT)
# vai lan roi moi tat bridge: neu chi trong cho bridge tu gui stop (sau 0.8 s) thi bridge
# co the bi tat truoc -> Pi giu lenh "drive" cuoi.
stop_robot() {
  for _ in 1 2 3 4 5; do
    timeout 3 python3 "$SCRIPT_DIR/ros2_mqtt_cmd.py" || echo "MQTT stop failed" >&2
    sleep 0.1
  done
}
cleanup() {
  kill -TERM $EXPLORE_PID $NAV_PID 2>/dev/null || true
  stop_robot
  kill -TERM $RSP_PID $BRIDGE_PID $FOXGLOVE_PID $LIDAR_PID $SLAM_PID 2>/dev/null || true
  pkill -f '/[r]osapi/rosapi_node' 2>/dev/null || true
  stop_robot
}
trap cleanup EXIT INT TERM

wait $RSP_PID $BRIDGE_PID $FOXGLOVE_PID $LIDAR_PID $SLAM_PID
