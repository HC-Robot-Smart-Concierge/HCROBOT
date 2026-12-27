"""Read-only admission checks and durable cursors for vehicle workflows."""
import asyncio
import hashlib
import json
import re
import time

import yaml
from sqlalchemy import select

from app.models.workflow_run import SCREEN_RUN_PREFIX, WorkflowRun


def check(key, ok, message, *, warning=False):
    return dict(key=key, level="ok" if ok else "warning" if warning else "block", message=message)


def report(checks, checkpoint=None):
    return dict(ready=not any(c["level"] == "block" for c in checks), checks=checks, checkpoint=checkpoint)


def require_ready(checks):
    for item in checks:
        if item["level"] == "block":
            raise ValueError(item["message"])


def live_undervoltage(sensors, robot_id, mqtt_id):
    from app.services.hardware.pi_sync import pi_sync
    if not sensors or (sensors.get("safety") or {}).get("undervoltage_now") is not True:
        return False
    actual, stamp = sensors.get("robot_id"), sensors.get("ts")
    matches = actual == robot_id or (actual == mqtt_id and robot_id == (pi_sync.profile or "RC-001"))
    return bool(matches and type(stamp) in (float, int) and -2 <= time.time() - stamp <= 5)


def robot_checks(bridge, robot_id, controller):
    """Only fresh Pi telemetry can establish that the drive is stopped."""
    from app.services.hardware.pi_sync import pi_sync
    status = bridge.get_status(robot_id=robot_id)
    sensors = bridge.get_latest_sensors(robot_id=robot_id) or {}
    hw = bridge.get_latest_hardware(robot_id=robot_id) or {}
    safety = sensors.get("safety") or {}
    online = status.get("broker_connected") is True and status.get("robot_online") is True
    stamp = sensors.get("ts")
    fresh = type(stamp) in (int, float) and -2 <= time.time() - stamp <= 5
    stopped = (fresh and safety.get("motion") == "stop" and sensors.get("emergency_stopped") is False
               and not sensors.get("motion_source"))
    owner = safety.get("controller")
    # The generic dashboard falls back to any online robot. Never use that
    # fallback to approve a drive on a different vehicle.
    actual = status.get("robot_id")
    paired = pi_sync.profile or "RC-001"
    matches = actual == robot_id or (robot_id == paired and actual == bridge.robot_id)
    checks = [
        check("identity", matches, f"Đúng robot {robot_id}" if matches else f"Chưa xác minh kết nối của {robot_id}."),
        check("mqtt", online, "MQTT đã kết nối" if online else "Chưa có kết nối MQTT với robot."),
        check("motion", stopped, "Xe đã dừng" if stopped else
              "Đang khóa dừng khẩn cấp." if sensors.get("emergency_stopped") else
              "Chưa có dữ liệu động cơ mới. Kiểm tra kết nối và đồng hồ Pi." if not fresh else
              "Chờ xe dừng và xác nhận trạng thái động cơ."),
        check("controller", owner == controller,
              "Đúng bộ điều khiển" if owner == controller else
              "Bộ điều khiển khác đang giữ quyền lái." if owner else "Xe chưa báo quyền điều khiển.",
              warning=owner is None),
    ]
    if live_undervoltage(sensors, robot_id, bridge.robot_id):
        checks.append(check("power", False, "Pi đang thiếu áp. Kiểm tra nguồn trước khi chạy."))
    elif (hw.get("eco") or {}).get("active") is True:
        checks.append(check("eco", True, "Pi đang giảm tải cho workflow."))
    battery = (hw.get("battery") or {}).get("percent")
    if type(battery) in (int, float) and 0 <= battery <= 100:
        checks.append(check("battery", battery > 20, f"Pin {battery:g}%" + (" · Kiểm tra trước khi chạy" if battery <= 20 else ""), warning=True))
    else:
        checks.append(check("battery", False, "Chưa có số đo pin", warning=True))
    wifi = hw.get("wifi") or {}
    dbm = wifi.get("signal_dbm")
    measured = type(dbm) in (int, float) and -120 <= dbm < 0
    checks.append(check("wifi", measured and dbm > -76 and wifi.get("status") != "WEAK",
                        f"Wi-Fi {dbm:g} dBm" if measured else "Chưa có số đo Wi-Fi", warning=True))
    return checks


def map_revision(path, zones):
    """Include the raster, map transform and saved safety boundaries."""
    if not path.is_file():
        return None
    try:
        raw = path.read_bytes()
        image = (path.parent / yaml.safe_load(raw)["image"]).resolve()
        if image.parent != path.parent.resolve():
            raise ValueError("Ảnh bản đồ phải nằm cùng thư mục với tệp YAML.")
        fields = ("id", "type", "x", "y", "width", "height", "yaw", "vertices", "speed_limit")
        boundaries = {z.id: [getattr(z, k, None) for k in fields] for z in zones
                      if z.type in ("KEEP_OUT", "NO_STOP", "SLOW_SPEED", "SPEED_ZONE")}
        stamp = hashlib.sha256(raw)
        stamp.update(image.read_bytes())
        stamp.update(json.dumps(boundaries, sort_keys=True).encode())
        return stamp.hexdigest()
    except (OSError, TypeError, KeyError, yaml.YAMLError) as exc:
        raise ValueError("Không đọc được ảnh bản đồ.") from exc


def plan_revision(plan):
    data = {k: plan.get(k) for k in ("steps", "map_id", "map_revision", "config", "lanes")}
    return hashlib.sha256(json.dumps(data, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def advance_checkpoint(plan, event):
    """Persist the next unconfirmed step, independently of the bounded event log."""
    kind = event["type"]
    if plan.get("recovery_blocked"):
        return plan
    if kind in ("CANCELLED", "COMPLETED", "EVENT_TRIGGERED", "GUEST_HOLD"):
        return {**plan, "checkpoint": None, "recovery_blocked": kind != "GUEST_HOLD"}
    if kind not in ("STEP_STARTED", "STEP_COMPLETED", "ROUND_COMPLETED", "GUEST_RESUME", "ROUTE_TRACKING"):
        return plan
    steps = plan.get("steps") or []
    between_rounds = kind == "ROUND_COMPLETED"
    index = 0 if between_rounds else event.get("step_index")
    lap = event.get("round_index", 0)
    if type(index) is not int or type(lap) is not int or lap < 0 or not 0 <= index < len(steps):
        return {**plan, "checkpoint": None}
    config = plan.get("config") or {}
    if kind == "STEP_COMPLETED":
        params = steps[index].get("params") or {}
        target = params.get("next_step_id")
        route = params.get("source_route_step_id")
        if params.get("route_forever") and route and (
            index + 1 == len(steps) or (steps[index+1].get("params") or {}).get("source_route_step_id") != route
        ):
            target = route
        if target == "END":
            index = len(steps)
        elif target:
            index = next((i for i, s in enumerate(steps) if s.get("step_id") == target), -1)
        else:
            index += 1
        if index == len(steps):
            between_rounds = True
            lap += 1
    if between_rounds:
        index = 0
    if not 0 <= index < len(steps) or (config.get("repeat_mode") != "CONTINUOUS" and lap >= config.get("repeat_count", 1)):
        return {**plan, "checkpoint": None}
    previous = plan.get("checkpoint") or {}
    source = (steps[index].get("params") or {}).get("source_route_step_id")
    # Only project onto a segment once the worker actually entered the drawn
    # path. A failed initial approach must still visit the first marker.
    tracking = bool(source and (kind == "ROUTE_TRACKING" or (
        previous.get("tracking") and previous.get("round") == lap
        and previous.get("index") in (index, index - 1)
        and (steps[previous["index"]].get("params") or {}).get("source_route_step_id") == source
    )))
    cursor = dict(index=index, round=lap, interval=between_rounds, tracking=tracking, at=event.get("at", time.time()))
    return {**plan, "checkpoint": cursor}


def _recover_progress(directory, run_id, old, completed):
    """Fold the tail flushed by the worker after the last committed monitor tick."""
    path = directory / f"{run_id}.events.jsonl"
    offset = old.get("event_offset", 0)
    if type(offset) is not int or offset < 0:
        return None
    try:
        with path.open("rb") as stream:
            if stream.seek(0, 2) < offset:
                return None
            stream.seek(offset)
            tail = stream.read(1_048_577)
        if len(tail) > 1_048_576 or (tail and not tail.endswith(b"\n")):
            return None
        for line in tail.splitlines():
            event = json.loads(line)
            if not isinstance(event, dict) or not isinstance(event.get("type"), str):
                return None
            old = advance_checkpoint(old, event)
            completed += int(event["type"] == "STEP_COMPLETED")
    except FileNotFoundError:
        pass  # A different backend can still use the durable database cursor.
    except (OSError, ValueError):
        return None
    return old, completed


async def latest_checkpoint(db, workflow_id, robot_id, plan, directory):
    # A newer mission, including one cancelled by an operator, supersedes this cursor.
    run = await db.scalar(select(WorkflowRun).where(
        WorkflowRun.robot_id == robot_id, ~WorkflowRun.id.startswith(SCREEN_RUN_PREFIX),
        WorkflowRun.status != "SKIPPED",
    ).order_by(WorkflowRun.created_at.desc(), WorkflowRun.id.desc()).limit(1))
    if (not run or run.status != "FAILED" or run.active_robot_id or run.workflow_id != workflow_id
            or not re.fullmatch(r"RUN-[a-f0-9]{16,32}", run.id)):
        return None
    old = run.payload or {}
    deadline = old.get("schedule_end_at")
    if (old.get("recovery_blocked") or not old.get("map_revision")
            or (deadline is not None and deadline <= time.time()) or plan_revision(old) != plan_revision(plan)):
        return None
    recovered = await asyncio.to_thread(_recover_progress, directory, run.id, old, run.completed_steps or 0)
    if not recovered:
        return None
    old, completed = recovered
    cursor = old.get("checkpoint")
    if not isinstance(cursor, dict) or old.get("recovery_blocked"):
        return None
    index, lap = cursor.get("index"), cursor.get("round")
    if (type(index) is not int or not 0 <= index < len(plan["steps"]) or type(lap) is not int or lap < 0
            or (plan["config"].get("repeat_mode") != "CONTINUOUS" and lap >= plan["config"]["repeat_count"])):
        return None
    step = plan["steps"][index]
    if step["type"] not in ("MOVE", "WAIT"):
        return None
    return dict(index=index, round=lap, interval=cursor.get("interval") is True, at=cursor.get("at"),
                tracking=cursor.get("tracking") is True,
                run_id=run.id, title=step.get("title") or step["type"], type=step["type"],
                total=len(plan["steps"]), completed=completed, schedule_end_at=deadline)
