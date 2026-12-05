#!/usr/bin/env python3
"""Transition a ROS 2 lifecycle node (default /slam_toolbox) to active without ros2 daemon."""

from __future__ import annotations

import sys
import time
from typing import Optional

STATE_UNCONFIGURED = 1
STATE_INACTIVE = 2
STATE_ACTIVE = 3

TRANSITION_CONFIGURE = 1
TRANSITION_ACTIVATE = 3


def next_lifecycle_transition(state_id: int) -> Optional[int]:
    """Return the lifecycle transition ID needed to advance toward active."""
    if state_id == STATE_UNCONFIGURED:
        return TRANSITION_CONFIGURE
    if state_id == STATE_INACTIVE:
        return TRANSITION_ACTIVATE
    return None


def _call_service(node, client, request, timeout_sec: float):
    """Invoke a ROS 2 service synchronously with bounded spin time."""
    import rclpy

    future = client.call_async(request)
    rclpy.spin_until_future_complete(node, future, timeout_sec=timeout_sec)
    if not future.done():
        return None
    return future.result()


def activate_lifecycle_node(node_name: str = "/slam_toolbox", timeout_sec: float = 25.0) -> bool:
    """Wait for lifecycle services and step unconfigured -> inactive -> active."""
    import rclpy
    from lifecycle_msgs.srv import ChangeState, GetState

    rclpy.init()
    node = rclpy.create_node("slam_lifecycle_helper")
    get_client = node.create_client(GetState, f"{node_name}/get_state")
    change_client = node.create_client(ChangeState, f"{node_name}/change_state")
    deadline = time.monotonic() + timeout_sec
    last_label = "node chua san sang"

    try:
        while time.monotonic() < deadline:
            if not get_client.wait_for_service(timeout_sec=1.0) or not change_client.wait_for_service(timeout_sec=0.5):
                print(f"   ...cho {node_name}: {last_label}", flush=True)
                continue

            state_res = _call_service(node, get_client, GetState.Request(), timeout_sec=3.0)
            if state_res is None:
                print(f"   ...cho {node_name}: chua phan hoi get_state", flush=True)
                time.sleep(0.5)
                continue

            state_id = state_res.current_state.id
            last_label = f"{state_res.current_state.label} [{state_id}]"
            if state_id == STATE_ACTIVE:
                return True

            transition_id = next_lifecycle_transition(state_id)
            if transition_id is None:
                print(f"   ...cho {node_name}: {last_label}", flush=True)
                time.sleep(0.5)
                continue

            req = ChangeState.Request()
            req.transition.id = transition_id
            change_res = _call_service(node, change_client, req, timeout_sec=8.0)
            if not change_res or not change_res.success:
                print(f"   ...chuyen trang thai {node_name} tu {last_label} chua xong, thu lai...", flush=True)
                time.sleep(0.5)
                continue

            time.sleep(0.2)
    finally:
        node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()

    return False


if __name__ == "__main__":
    target = sys.argv[1] if len(sys.argv) > 1 else "/slam_toolbox"
    timeout = float(sys.argv[2]) if len(sys.argv) > 2 else 25.0
    sys.exit(0 if activate_lifecycle_node(target, timeout) else 1)
