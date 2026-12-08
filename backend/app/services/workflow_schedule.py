"""Schedule preview and weekly time window validation."""
from datetime import datetime, timedelta, timezone

from app.schemas.workflow import WorkflowExecutionConfig, WorkflowScheduleItem
from app.services.system_settings_service import TIMEZONE_OFFSETS_HOURS, get_tzinfo


# Explicit offsets also work on Windows without a system IANA timezone database.
ZONE_OFFSETS = dict(TIMEZONE_OFFSETS_HOURS)
MINUTES_PER_DAY = 24 * 60
MINUTES_PER_WEEK = 7 * MINUTES_PER_DAY


def _clock_minutes(value: str) -> int:
    hour, minute = map(int, value.split(":"))
    return hour * 60 + minute


def weekly_schedule_ranges(schedule: WorkflowScheduleItem):
    """Yield half-open UTC minute ranges in a Monday-based week."""
    if not schedule.enabled:
        return
    clock_start = _clock_minutes(schedule.time)
    duration = 1
    if schedule.end_time:
        duration = (_clock_minutes(schedule.end_time) - clock_start) % MINUTES_PER_DAY
    offset = ZONE_OFFSETS[schedule.timezone] * 60
    for day in schedule.days:
        start = (day * MINUTES_PER_DAY + clock_start - offset) % MINUTES_PER_WEEK
        end = start + duration
        yield start, min(end, MINUTES_PER_WEEK)
        if end > MINUTES_PER_WEEK:
            yield 0, end - MINUTES_PER_WEEK


def screen_schedule_at(config: WorkflowExecutionConfig, start: datetime):
    """Return the enabled screen slot at this UTC minute and its cutoff."""
    if config.execution_mode != "SCREEN" or config.route or config.ui_start_disconnected:
        return None
    for schedule in config.schedules:
        local = start.astimezone(get_tzinfo(schedule.timezone))
        if not schedule.enabled or local.weekday() not in schedule.days or local.strftime("%H:%M") != schedule.time:
            continue
        if not schedule.end_time:
            return schedule, None
        duration = (_clock_minutes(schedule.end_time) - _clock_minutes(schedule.time)) % MINUTES_PER_DAY
        return schedule, (start + timedelta(minutes=duration)).timestamp()
    return None


def preview_schedule(config: WorkflowExecutionConfig, now=None, limit=5):
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        raise ValueError("now must include a timezone")
    upcoming = set()
    for schedule in config.schedules:
        if not schedule.enabled:
            continue
        tz = get_tzinfo(schedule.timezone)
        today = now.astimezone(tz).date()
        hour, minute = map(int, schedule.time.split(":"))
        # Five weekly occurrences can span more than one month.
        for offset in range(limit * 7 + 1):
            day = today + timedelta(days=offset)
            if day.weekday() not in schedule.days:
                continue
            candidate = datetime(day.year, day.month, day.day, hour, minute, tzinfo=tz)
            if candidate > now:
                upcoming.add(candidate.astimezone(timezone.utc))
    return sorted(upcoming)[:limit]
