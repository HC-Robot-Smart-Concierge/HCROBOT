"""Dispatch due robot maintenance schedules to the Maintenance queue."""

import asyncio
import logging
import uuid
from datetime import datetime, timezone

from sqlalchemy import select

from app.models.robot import Robot, RobotMaintenanceSchedule
from app.models.support_request import SupportRequest
from app.repositories.robot_repository import RobotRepository

logger = logging.getLogger(__name__)
POLL_SECONDS = 10
BATCH_SIZE = 20
SOURCE = "Robot maintenance schedule"
OPEN_SCHEDULE_STATUSES = ("Scheduled", "Overdue", "In Progress")


async def dispatch_due_maintenance(sessions=None, *, now=None):
    from app.api.v1.endpoints.operations.shared import (
        create_department_notification, queue_notification_broadcast,
    )

    if sessions is None:
        from app.core.database import AsyncSessionLocal
        sessions = AsyncSessionLocal
    if now is None:
        now = datetime.now(timezone.utc).replace(tzinfo=None)

    async with sessions() as db:
        schedule = RobotMaintenanceSchedule
        # The ticket uses the schedule ID as its primary key in support_requests.
        # The row lock serializes dispatch with schedule edits and other workers.
        already_dispatched = select(SupportRequest.id).where(SupportRequest.id == schedule.id).exists()
        result = await db.execute(
            select(schedule, Robot)
            .join(Robot, Robot.id == schedule.robot_id)
            .where(
                schedule.status.in_(OPEN_SCHEDULE_STATUSES),
                schedule.scheduled_date <= now,
                ~already_dispatched,
            )
            .order_by(schedule.scheduled_date, schedule.id)
            .limit(BATCH_SIZE)
            .with_for_update(of=schedule, skip_locked=True)
        )
        repo = RobotRepository(db)
        notifications = []
        for item, robot in result.all():
            # Recheck with a fresh statement after acquiring the lock.
            if await db.get(SupportRequest, item.id) is not None:
                continue

            location = robot.current_location or robot.code
            description = "\n".join(filter(None, (
                f"Robot: {robot.name} ({robot.code})",
                f"Hạng mục: {item.component} · {item.maintenance_type}",
                f"Lịch bảo trì: {item.id}",
                f"Kỹ thuật viên: {item.assigned_technician}" if item.assigned_technician else None,
                item.notes,
            )))
            ticket = SupportRequest(
                id=item.id,
                ticket_code=f"MN-{uuid.uuid4().hex[:24].upper()}",
                title=item.title,
                description=description,
                room_number=location[:50],
                guest_name=robot.name,
                source=SOURCE,
                department_id="DEP-MAINTENANCE",
                service_type_id="ST-MAINTENANCE",
                assigned_robot_id=item.robot_id,
                assigned_staff_name=item.assigned_technician,
                status="In Progress" if item.status == "In Progress" else "Pending",
            )
            ticket.priority = item.priority
            db.add(ticket)
            if item.status == "Scheduled":
                item.status = "Overdue"
            item.updated_at = now
            await repo.add_next_maintenance_schedule(item, now)
            notifications.append(await create_department_notification(
                db=db,
                department="Maintenance",
                title=f"Đến lịch bảo trì robot: {item.title}",
                description=f"{robot.name} ({robot.code}) · {location}",
                request_id=ticket.id,
                request_type="maintenance",
                send_realtime=False,
            ))

        await db.commit()
        for notification in notifications:
            queue_notification_broadcast(notification)
        return len(notifications)


async def sync_maintenance_ticket_status(db, ticket, now, *, completed=False):
    """Update the schedule when staff accepts or completes its ticket."""
    if ticket.source != SOURCE or (not completed and ticket.status != "In Progress"):
        return
    repo = RobotRepository(db)
    schedule = await repo.get_maintenance_by_id(ticket.id, for_update=True)
    if schedule is None or schedule.status not in OPEN_SCHEDULE_STATUSES:
        return

    schedule.status = "Completed" if completed else "In Progress"
    if completed:
        schedule.completed_date = now
    schedule.updated_at = now


async def robot_maintenance_loop():
    while True:
        try:
            await dispatch_due_maintenance()
        except Exception:
            logger.exception("Could not dispatch due robot maintenance")
        await asyncio.sleep(POLL_SECONDS)
