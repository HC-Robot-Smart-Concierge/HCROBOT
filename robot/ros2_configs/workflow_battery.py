"""Leave the running steps when the battery is low and run the branch drawn for it. No ROS.

Mixed into the workflow Executor. The backend writes the Pi's estimate into the control file;
an unknown or old value never triggers the branch.
"""
import math
import time
from uuid import uuid4

BATTERY_MAX_AGE_SEC = 30.0
BATTERY_SPEECH_GRACE_SEC = 8.0


def battery_presentation_duration(step):
    """Give the screen time to render or speak while the vehicle is stationary."""
    params = step.get("params") or {}
    if step["type"] == "SPEAK":
        speech = params.get("speech_text") or params.get("text") or ""
        words = len(speech.split()) if isinstance(speech, str) else 0
        rate = params.get("voice_speed", 1)
        if isinstance(rate, bool) or not isinstance(rate, (int, float)) or not math.isfinite(rate) or rate <= 0:
            rate = 1
        return min(60.0, max(3.0, 2.0 + 0.5 * words / rate))
    duration = params.get("timeout") or params.get("slide_duration_sec") or 10
    if isinstance(duration, bool) or not isinstance(duration, (int, float)) or not math.isfinite(duration):
        return 10.0
    return min(60.0, max(3.0, duration))


class LowBattery(Exception):
    def __init__(self, percent):
        super().__init__(f'Pin {round(percent)}%')
        self.percent = percent


def low_battery_branch(config):
    return next((b for b in (config or {}).get('event_branches') or [] if b.get('event') == 'LOW_BATTERY'), None)


def low_battery_percent(control, branch, now):
    """The percent that must trigger the branch, or None."""
    percent, at = control.get('battery_percent'), control.get('battery_at')
    for value in (percent, at):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            return None
    if now - at > BATTERY_MAX_AGE_SEC:
        return None
    return percent if percent < branch.get('threshold_percent', 20) else None


def nearest_charger(params, read_robot_xy):
    """Resolve a charger MOVE, only reading the robot position when it has candidates."""
    candidates = params.get('charger_candidates')
    if not candidates:
        return params
    robot_xy = read_robot_xy()
    best = min(candidates, key=lambda c: math.dist((c['target_x'], c['target_y']), robot_xy))
    return {**params, **best}


class BatteryBranchMixin:
    in_battery_branch = False

    def setup_battery_branch(self, plan):
        self.battery_branch = low_battery_branch(plan.get('config'))

    def check_battery(self):
        if self.battery_branch is None or self.in_battery_branch:
            return
        percent = low_battery_percent(self.last_control, self.battery_branch, time.time())
        if percent is not None:
            raise LowBattery(percent)

    def run_parallel_battery_presentation(self, steps, ids, first_id, second_id):
        """Start both kiosk steps together and return their shared continuation."""
        first, second = steps[ids[first_id]], steps[ids[second_id]]
        speak, show = (first, second) if first["type"] == "SPEAK" else (second, first)
        presentation_id = uuid4().hex
        self.index = ids[speak["step_id"]]
        self.emit('STEP_STARTED', f"{speak.get('title') or 'SPEAK'} + {show.get('title') or 'SHOW'}",
                  battery_show_index=ids[show["step_id"]], battery_presentation_id=presentation_id)
        started = time.monotonic()
        show_until = started + battery_presentation_duration(show)
        deadline = max(show_until, started + battery_presentation_duration(speak) + BATTERY_SPEECH_GRACE_SEC)
        params = speak["params"]
        speech = params.get("speech_text") or params.get("text") or ""
        has_speech = isinstance(speech, str) and bool(speech.strip())
        while time.monotonic() < deadline:
            self.spin_checked()
            finished = not has_speech or self.last_control.get('battery_speech_done') == presentation_id
            if finished and time.monotonic() >= show_until:
                break
        self.emit('STEP_COMPLETED')
        self.index = ids[show["step_id"]]
        self.emit('STEP_COMPLETED')
        return show["params"]["next_step_id"]

    def run_battery_branch(self, low):
        """Low battery wins over the current step: cancel it, run the branch, end the run."""
        self.in_battery_branch = True  # runs once, and no guest holds on the way to the charger
        self.emit('EVENT_TRIGGERED', f"{low} dưới {self.battery_branch.get('threshold_percent', 20)}%: bỏ dở tuyến.")
        self._abandon_goal()
        steps = self.plan['steps']
        target = self.battery_branch.get('next_step_id')
        if target != 'END':
            self.readiness.update(None, time.monotonic())
            self._wait_navigation_ready()
            ids = {step['step_id']: i for i, step in enumerate(steps)}
            if second := self.battery_branch.get('parallel_step_id'):
                target = self.run_parallel_battery_presentation(steps, ids, target, second)
            self.run_steps(steps, ids, ids[target])
        self.emit('COMPLETED', f'Dừng tuyến do pin yếu ({round(low.percent)}%).')
