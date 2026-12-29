#!/bin/bash
set -e

source /opt/ros/jazzy/setup.bash
export ROS_DOMAIN_ID=0

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/bridge_ports.sh"
MODE="${1:-navigation}"
MAP_NAME="${2:-MAP_MAIN}"

echo "=== DON VIEWER RVIZ/VNC CU ==="
killall -9 Xvfb x11vnc websockify rviz2 2>/dev/null || true
pkill -f "[X]vfb :99" 2>/dev/null || true
pkill -f "[w]ebsockify.*6080" 2>/dev/null || true
fuser -k 6080/tcp 5900/tcp 2>/dev/null || true
rm -f /tmp/.X99-lock /tmp/.X11-unix/X99 2>/dev/null || true

MAPPING_RUNNING=false
LAUNCH_PID=""
READY_TOKEN=""
if { [ "$MODE" = "mapping" ] || [ "$MODE" = "MAPPING" ]; } \
  && pgrep -f "[l]idar_ws_to_ros2.py" >/dev/null \
  && pgrep -f "[a]sync_slam_toolbox_node" >/dev/null; then
    MAPPING_RUNNING=true
fi

# Serialize rapid launch requests so concurrent cleanups never collide.
exec 9>/tmp/hcrobot-wsl-launch.lock
flock -w 25 9 || { echo "ERROR: Mot phien khoi dong ROS 2 khac dang chay qua lau." >&2; exit 1; }

port_open() {
    timeout 1 bash -c "echo >/dev/tcp/127.0.0.1/$1" 2>/dev/null
}

if [ "$MAPPING_RUNNING" = true ]; then
    echo "MAPPING dang chay: giu nguyen pose graph va occupancy map hien tai."

    if ! port_open "$ROSBRIDGE_PORT"; then
        pkill -f '[r]os2 launch rosbridge_server' 2>/dev/null || true
        pkill -f '/[r]osapi/rosapi_node' 2>/dev/null || true
        nohup ros2 launch rosbridge_server rosbridge_websocket_launch.xml \
          port:="$ROSBRIDGE_PORT" >/tmp/hcrobot-rosbridge.log 2>&1 &
    fi
    if ! port_open "$FOXGLOVE_PORT"; then
        pkill -f '[r]os2 launch foxglove_bridge' 2>/dev/null || true
        nohup ros2 launch foxglove_bridge foxglove_bridge_launch.xml \
          port:="$FOXGLOVE_PORT" address:=0.0.0.0 use_sim_time:=False \
          >/tmp/hcrobot-foxglove.log 2>&1 &
    fi
else
    echo "Khoi dong ROS 2 mode=$MODE, map=$MAP_NAME"
    READY_TOKEN="$$-$(date +%s)"
    rm -f /tmp/hcrobot-runtime-ready
    if [ "$MODE" = "mapping" ] || [ "$MODE" = "MAPPING" ]; then
        HCROBOT_READY_TOKEN="$READY_TOKEN" nohup bash "$SCRIPT_DIR/start_wsl_slam.sh" \
          9>&- >/tmp/hcrobot-slam.log 2>&1 &
    else
        HCROBOT_READY_TOKEN="$READY_TOKEN" nohup bash "$SCRIPT_DIR/start_wsl_navigation.sh" "$MAP_NAME" \
          9>&- >/tmp/hcrobot-navigation.log 2>&1 &
    fi
    LAUNCH_PID=$!
    sleep 1
fi

echo "Dang cho Rosbridge :$ROSBRIDGE_PORT va Foxglove :$FOXGLOVE_PORT..."
for _attempt in $(seq 1 45); do
    if [ -n "$LAUNCH_PID" ] && ! kill -0 "$LAUNCH_PID" 2>/dev/null; then
        echo "ERROR: Tien trinh ROS 2 da thoat som khi khoi dong." >&2
        exit 1
    fi
    if { [ -z "$READY_TOKEN" ] || [ "$(cat /tmp/hcrobot-runtime-ready 2>/dev/null)" = "$READY_TOKEN" ]; } \
      && port_open "$ROSBRIDGE_PORT" && port_open "$FOXGLOVE_PORT"; then
        echo "READY: rosbridge=ws://127.0.0.1:$ROSBRIDGE_PORT foxglove=ws://127.0.0.1:$FOXGLOVE_PORT"
        flock -u 9 2>/dev/null || true
        exec 9>&-
        if [ "${HCROBOT_KEEP_ALIVE:-0}" = "1" ] && [ -n "$LAUNCH_PID" ]; then
            # Keep an active wsl.exe client attached so Windows WSL2 does not
            # systemd-shutdown Ubuntu-24.04 after the 8s idle timeout.
            wait "$LAUNCH_PID" || true
        fi
        exit 0
    fi
    sleep 1
done

echo "ERROR: ROS 2/Foxglove khong san sang sau 45 giay." >&2
exit 1
