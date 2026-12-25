"""Shared state of a parallel run: vehicle phase, guest reports and the robot-screen status."""

TERMINAL_EVENTS = {"COMPLETED", "FAILED", "CANCELLED"}
MOVING_EVENTS = {"STARTED", "STEP_STARTED", "STEP_COMPLETED", "ROUND_COMPLETED", "GUEST_RESUME"}


def new_guest_state():
    return {"hold_id": None, "hold_until": None, "done": False, "request_seq": 0}


def run_phase(previous, event_type):
    """Phase after one executor event, including a battery branch that can preempt a hold."""
    if event_type in TERMINAL_EVENTS:
        return "DONE"
    if previous in {"DONE", "CHARGING"}:
        return previous
    if event_type == "EVENT_TRIGGERED":
        return "CHARGING"
    if event_type == "GUEST_HOLD":
        return "GUEST_HOLD"
    if previous == "GUEST_HOLD" and event_type != "GUEST_RESUME":
        return previous
    return "MOVING" if event_type in MOVING_EVENTS else (previous or "MOVING")


def begin_guest_hold(guest, hold_id):
    """Re-reading the same executor event must not undo an acknowledged DONE."""
    if guest.get("hold_id") != hold_id:
        guest.update(hold_id=hold_id, hold_until=None, done=False)


def apply_guest_report(guest, phase, state, idle_ms, no_interaction_sec, now, *, hold_id=None):
    """Update the guest state in place. Returns False for a report that no longer applies."""
    if state == "REQUEST":
        if phase != "MOVING":
            return False
        guest["request_seq"] += 1
        guest["done"] = False
        guest["hold_until"] = now + no_interaction_sec
        return True
    if phase != "GUEST_HOLD" or not hold_id or hold_id != guest.get("hold_id"):
        return False
    if guest["done"]:
        return state == "DONE"  # A previous reply may have been lost.
    if state == "DONE":
        guest.update(hold_until=None, done=True)
    else:
        guest["hold_until"] = now - idle_ms / 1000 + no_interaction_sec
    return True


def clear_guest_hold(guest):
    """The executor resumed: late reports must not affect the next hold (request_seq is kept)."""
    guest.update(hold_id=None, hold_until=None, done=False)


def guest_control_fields(guest):
    return {"guest_hold_id": guest.get("hold_id"), "guest_hold_until": guest["hold_until"], "guest_done": guest["done"],
            "guest_request_seq": guest["request_seq"], "guest_request_source": guest.get("request_source"),
            "guest_request_step_id": guest.get("request_step_id")}


def guest_source_step_ids(lanes):
    """Match the graph's Có khách wires, including its default for older workflows."""
    screen = lanes.get("screen") or []
    if not lanes.get("guest") or not screen:
        return []
    marked = [step["step_id"] for step in screen if (step.get("params") or {}).get("guest_link")]
    return marked or [screen[0]["step_id"]]


def status_payload(run, item):
    parallel = item.get("parallel") or {}
    lanes = item.get("lanes") or {}
    guest = (item.get("guest") or {}) if item.get("phase") == "GUEST_HOLD" else {}
    return {
        "type": "ROBOT_RUN_STATUS", "robot_id": run.robot_id, "run_id": run.id,
        "workflow_id": run.workflow_id, "workflow_name": run.name, "status": run.status,
        "phase": item.get("phase") or "MOVING", "step_title": item.get("step_title"),
        "status_seq": item.get("status_seq", 0),
        "guest_hold_id": guest.get("hold_id"), "guest_done": bool(guest.get("done")),
        "step_index": run.current_step_index, "total_steps": run.total_steps,
        "parallel": bool(parallel), "no_interaction_sec": parallel.get("no_interaction_sec", 300),
        "battery_branch": bool(item.get("battery_branch")),
        "battery_branch_triggered": bool(item.get("battery_branch_triggered")),
        "battery_custom": bool(item.get("battery_custom")),
        "battery_presentation": item.get("battery_presentation"),
        "cooldown_sec": parallel.get("cooldown_sec", 30),
        "screen_steps": lanes.get("screen") or [], "guest_steps": lanes.get("guest") or [],
        "guest_source_step_ids": item.get("guest_sources") or [],
    }
