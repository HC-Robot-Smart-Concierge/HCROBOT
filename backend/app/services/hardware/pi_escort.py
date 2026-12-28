"""Standalone kiosk guidance executed by the Pi's local Nav2 controller."""
import asyncio
from datetime import datetime, timedelta
import time

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.models.workflow_run import WorkflowRun

OWNER = "pi-kiosk"
OUTCOMES = {"SUCCEEDED": "COMPLETED", "CANCELED": "CANCELLED",
            "FAILED": "FAILED", "INTERRUPTED": "FAILED"}


def available(profile, state):
    sync = state.get("map_sync") or {}
    return bool(profile and state.get("online") and state.get("mission_lookup")
                and state.get("session") and not state.get("blocked")
                and sync.get("controller") == "pi" and sync.get("stationary")
                and not sync.get("switching") and sync.get("epoch")
                and state.get("state") not in ("STARTING", "RUNNING"))


def complete(run, record):
    """Never infer arrival from silence or a different job's status."""
    if (not run.active_robot_id or run.owner != OWNER or not record
            or record.get("mission_id") != run.id.removeprefix("GUIDE-")):
        return False
    outcome = OUTCOMES.get(record.get("state"))
    if not outcome:
        return False
    finished = datetime.utcfromtimestamp(record["updated"])
    run.status = outcome
    run.completed_at = finished
    run.completed_steps = int(outcome == "COMPLETED")
    run.error = record.get("detail") if outcome == "FAILED" else None
    run.active_robot_id = None
    run.events = [*(run.events or []), dict(type="PI_RESULT", state=record["state"],
                  at=record["updated"], synced_at=datetime.utcnow().isoformat() + "Z")]
    return True


async def start(runtime, bridge, task, context, point, params):
    from app.services.workflow_runtime import run_view
    mid = task.mission_id
    rid = "GUIDE-" + mid
    now = datetime.utcnow()
    # Reserve before publishing. A NULL heartbeat has no WSL lease to expire.
    run = WorkflowRun(id=rid, workflow_id=rid, robot_id=task.robot_id, active_robot_id=task.robot_id,
                      name=f"Dẫn đường · {point.name}", owner=OWNER, status="RUNNING",
                      created_at=now, total_steps=1, events=[], payload={
                          "map_id": task.map_id, "map_version": context["map_version"],
                          "steps": [dict(step_id="guide", type="MOVE", title=point.name, params=params)]})
    async with runtime.sessions() as db:
        db.add(run)
        try:
            await db.commit()
        except IntegrityError:
            await db.rollback()
            existing = await db.get(WorkflowRun, rid)
            if existing:
                return run_view(existing)
            raise ValueError("Robot đang có nhiệm vụ khác.") from None
    payload = {**task.model_dump(exclude={"robot_id"}), **context}

    def dispatch():
        # A slow DB commit must not launch a stale trip after reconciliation.
        state = bridge.get_mission_status()
        if (datetime.utcnow() - now > timedelta(seconds=5) or not available(task.robot_id, state)
                or state.get("session") != context["session"]):
            return {"reason": "mqtt_not_ready:stale"}
        return bridge.publish_system_command("navigate_endpoint", payload, wait_ack_sec=5)

    response = await asyncio.to_thread(dispatch)
    ack = response.get("ack") or {}
    async with runtime.sessions() as db:
        run = await db.get(WorkflowRun, rid, with_for_update=True)
        if run.active_robot_id:
            if response.get("acked") and ack.get("ok"):
                run.started_at = now
            elif response.get("acked") or str(response.get("reason", "")).startswith("mqtt_not_ready:"):
                complete(run, dict(mission_id=mid, state="FAILED", detail=ack.get("detail") or "offline",
                                   updated=time.time()))
            # A lost acknowledgement is ambiguous. Never dispatch the goal twice.
            await db.commit()
            await db.refresh(run)
        return run_view(run)


async def reconcile(runtime, bridge, profile, state):
    if not profile or not state.get("online") or not state.get("mission_lookup"):
        return
    async with runtime.sessions() as db:
        run = await db.scalar(select(WorkflowRun).where(
            WorkflowRun.owner == OWNER, WorkflowRun.active_robot_id == profile))
        if not run:
            return
        rid, created = run.id, run.created_at
        stopping = run.status == "CANCELLING"
        started = run.started_at
    mid = rid.removeprefix("GUIDE-")
    record = state
    if state.get("mission_id") != mid:
        # The Pi only accepts fresh commands for five seconds. Query its journal
        # after that window, including when a newer mission replaced the snapshot.
        if datetime.utcnow() - created < timedelta(seconds=15):
            return
        reply = await asyncio.to_thread(bridge.publish_system_command, "mission_lookup",
                                        {"mission_id": mid}, wait_ack_sec=2)
        ack = reply.get("ack") or {}
        if not (reply.get("acked") and ack.get("ok") and ack.get("mission_id") == mid
                and ack.get("detail") == "mission_lookup" and "record" in ack):
            return
        record = ack["record"]
        if record is None:
            if started:
                return
            record = dict(mission_id=mid, state="FAILED", detail="not_received", updated=ack["ts"])
    if record.get("mission_id") != mid:
        return
    if record["state"] in ("STARTING", "RUNNING"):
        if stopping and state.get("mission_id") == mid:
            await asyncio.to_thread(bridge.publish_system_command, "stop", wait_ack_sec=1)
        if started or record["state"] == "STARTING":
            return
    async with runtime.sessions() as db:
        run = await db.get(WorkflowRun, rid, with_for_update=True)
        if run and run.active_robot_id == profile and run.owner == OWNER:
            if record["state"] == "RUNNING":
                run.started_at = created
            elif not complete(run, record):
                return
            await db.commit()
