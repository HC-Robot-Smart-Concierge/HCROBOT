"""The Pi's battery estimate, for runs that have a low-battery branch."""
import math
import os
import time

PI5_IP = os.getenv("PI5_IP", "100.93.152.7")
POLL_SECONDS = 5.0
SIMULATION_SECONDS = 15 * 60


def battery_percent(payload):
    """Percent from the Pi's /system/power answer, or None when it has no estimate."""
    battery = payload.get("battery") if isinstance(payload, dict) else None
    if not isinstance(battery, dict) or battery.get("available") is not True:
        return None
    percent = battery.get("percent")
    if isinstance(percent, bool) or not isinstance(percent, (int, float)) or not math.isfinite(percent):
        return None
    return float(percent) if 0 <= percent <= 100 else None


async def read_battery():
    import httpx
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            response = await client.get(f"http://{PI5_IP}:8000/api/v1/system/power")
            response.raise_for_status()
            return battery_percent(response.json())
    except (httpx.HTTPError, ValueError):
        return None


def has_battery_branch(config):
    return any(b.get("event") == "LOW_BATTERY" for b in (config or {}).get("event_branches") or [])


class BatterySimulation:
    """A pretended percent for trying the low-battery branch. Kept in memory, so a restart ends it."""

    def __init__(self):
        self._percent = None
        self._until = 0.0

    def set(self, percent):
        self._percent = percent
        self._until = time.monotonic() + SIMULATION_SECONDS

    @property
    def percent(self):
        return self._percent if time.monotonic() < self._until else None


simulation = BatterySimulation()


async def run_percent():
    """What running workflows use: the pretended percent if one is set, else the Pi's estimate."""
    if simulation.percent is not None:
        return simulation.percent
    real = await read_battery()
    # It may have been switched on while the Pi was answering.
    return real if simulation.percent is None else simulation.percent
