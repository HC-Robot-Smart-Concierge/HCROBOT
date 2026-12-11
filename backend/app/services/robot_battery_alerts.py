"""Notify Admin each time the robot's battery falls through a level (85, 65, 45, 25, 15 %).

Every teammate's backend shares one database, so the stored robots.battery_level is the
shared memory: a reading is written with a compare-and-set on the previous value, and only
the backend whose write succeeds sends the notification.
"""
import asyncio
import logging
from datetime import datetime, timezone

from sqlalchemy import select, update

from app.models.robot import Robot
from app.repositories.robot_repository import DEFAULT_ROBOT_ID
from app.services.workflow_battery import run_percent

logger = logging.getLogger(__name__)

THRESHOLDS = (85, 65, 45, 25, 15)
URGENT_AT = 25
POLL_SECONDS = 10.0
# A voltage estimate wobbles a few percent under load. A rise replaces the stored level
# only when it is this large (charging), so 84 -> 86 -> 84 does not alert twice.
RECHARGE_STEP = 5


def next_stored_level(stored, reading):
    """The lowest level seen since the last recharge."""
    if stored is None or reading < stored or reading >= stored + RECHARGE_STEP:
        return reading
    return stored


def crossed_level(previous, current):
    """The lowest threshold passed on the way from previous down to current, or None."""
    if previous is None:
        return None
    passed = [level for level in THRESHOLDS if current <= level < previous]
    return min(passed) if passed else None


async def notify_admin(db, robot, percent, level):
    from app.api.v1.endpoints.operations.shared import create_department_notification
    await create_department_notification(
        db=db,
        department="Admin",
        title=f"[PIN] Robot {robot.code} còn {percent}% pin",
        description=(f"Pin của {robot.name} ({robot.code}) đã giảm qua mốc {level}% "
                     f"(hiện {percent}%) tại {robot.current_location}."
                     + (" Hãy cho robot về trạm sạc." if level <= URGENT_AT else "")),
        request_id=robot.id,
        request_type="robot_alert",
        type="UrgentAlert" if level <= URGENT_AT else "Warning",
    )


async def check_battery(sessions=None, read=run_percent, notify=notify_admin):
    """Record one reading; returns the threshold that was announced, if any.

    The reading is the Physical Map battery simulation while it is on (the robot has no
    battery sensor yet), otherwise the Pi's estimate when it reports one.
    """
    if sessions is None:
        from app.core.database import AsyncSessionLocal
        sessions = AsyncSessionLocal
    percent = await read()
    if percent is None:  # No simulation and no Pi estimate: keep the last known level.
        return None
    reading = max(0, min(100, round(percent)))
    async with sessions() as db:
        robot = await db.scalar(select(Robot).where(Robot.code == DEFAULT_ROBOT_ID))
        if robot is None:
            return None
        previous = robot.battery_level
        stored = next_stored_level(previous, reading)
        if stored == previous:
            return None
        same_previous = Robot.battery_level.is_(None) if previous is None else Robot.battery_level == previous
        result = await db.execute(update(Robot).where(Robot.id == robot.id, same_previous).values(
            battery_level=stored, updated_at=datetime.now(timezone.utc).replace(tzinfo=None)))
        if getattr(result, "rowcount", 0) != 1:  # Another backend recorded this change first.
            await db.rollback()
            return None
        level = crossed_level(previous, stored)
        if level is not None:
            await notify(db, robot, stored, level)
        await db.commit()
        return level


async def battery_alert_loop(sessions=None):
    while True:
        try:
            await check_battery(sessions)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # A database or network hiccup must not end the loop.
            logger.warning("Battery alert check failed: %s", exc)
        await asyncio.sleep(POLL_SECONDS)
