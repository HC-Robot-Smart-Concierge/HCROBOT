"""Stop for a guest and resume the same route point. Mixed into the workflow Executor.

The host provides: emit, check_control, last_control, spin_idle, stop_owned_goal, follow_route,
_refresh_active_goals, _route_robot_xy, _wait_navigation_ready, readiness, index, goal,
goal_future and finished_goal_ids. This module imports no ROS package.
"""
import json
import math
import time
from uuid import uuid4

from route_block_logic import RouteBlockDetector
from workflow_navigation_logic import (
    MAX_RELOCALIZE_RETRIES,
    RELOCALIZE_WAIT_TIMEOUT_SEC,
    is_auto_relocalizing,
    route_pose_targets,
    route_rejoin_xy,
    route_segment_end,
)

REACHED_CLEARANCE_M = 0.35
CANCEL_SETTLE_SEC = 1.0
FACE_MAX_GAP_SEC = 1.0
# Departure delay after guest explicitly finishes a session.
FACE_LEAVE_SEC = 10.0
# Wait 5 minutes (300s) with no detected face before resuming vehicle movement.
NO_FACE_LEAVE_SEC = 300.0
ESCORT_ARRIVAL_SEC = 5.0
ESCORT_ARRIVAL_SPEECH_TIMEOUT_SEC = 45.0


class GuestHold(Exception):
    """A face from the Pi camera or a screen request starts a guest hold."""


class LocalizationHold(Exception):
    """Localization was lost while moving; pause until auto-relocalization succeeds, then resume."""


class EscortStopped(Exception):
    """The guest stopped their own navigation goal."""


class GuestHoldMixin:
    in_battery_branch = False  # see workflow_battery.py
    route_resuming = False  # continue the drawn route from the robot, not from its first point
    route_rejoining = False  # after a pause, re-enter the interrupted segment

    def setup_guest_hold(self, plan):
        config = (plan.get('config') or {}).get('parallel') or {}
        self.parallel = config if config.get('enabled') else None
        self.face_enabled = bool(self.parallel and (plan.get('lanes') or {}).get('guest'))
        self.last_face_at = self.last_vision_at = None
        self.guest_holding = False
        self.relocalizing_hold = False
        self.route_tracking_started = False
        self.guest_cooldown_until = 0.0
        self.guest_seq_seen = 0
        self.face_present = RouteBlockDetector(confirm_sec=0.35, max_gap_sec=FACE_MAX_GAP_SEC)
        self.face_absent = RouteBlockDetector(confirm_sec=0.8, max_gap_sec=FACE_MAX_GAP_SEC)
        self.face_confirmed = self.face_reported = False
        self.last_control = {}
        self.escort_cancellable = None
        self.escort_return_id = None

    def check_escort_cancel(self):
        command = self.last_control.get('guest_escort') or {}
        if self.escort_cancellable and command.get('id') == self.escort_cancellable and command.get('cancel'):
            raise EscortStopped()

    def on_person_detections(self, msg):
        if not self.face_enabled:
            return
        try:
            payload = json.loads(msg.data)
        except (TypeError, ValueError):
            return
        if not isinstance(payload, dict) or 'pi_face_detected' not in payload:
            return
        detected = payload['pi_face_detected']
        if type(detected) is not bool:
            self.face_present.reset()
            self.face_absent.reset()
            self.face_confirmed = False
            return
        now = time.monotonic()
        self.last_vision_at = now
        if detected:
            self.last_face_at = now
        self.face_confirmed = self.face_present.update(detected, now)
        if self.face_absent.update(not detected, now):
            self.face_reported = False

    def check_guest_interrupt(self):
        if not self.parallel or self.guest_holding or self.relocalizing_hold or self.in_battery_branch:
            return
        screen_step = self.last_control.get('guest_screen_step_id')
        sequence = self.last_control.get('guest_request_seq') or 0
        if sequence > self.guest_seq_seen:
            self.guest_seq_seen = sequence
            if screen_step and screen_step == self.last_control.get('guest_request_step_id'):
                self.face_reported = self.face_confirmed
                if self.last_control.get('guest_request_source') == 'PI_CAMERA':
                    raise GuestHold('Màn hình nhận diện khách từ camera Pi')
                if self.last_control.get('guest_request_source') == 'PHONE_CAMERA':
                    raise GuestHold('Màn hình nhận diện khách từ camera điện thoại dự phòng')
                raise GuestHold('Khách chạm màn hình')
        now = time.monotonic()
        if (screen_step and self.face_enabled and not self.face_reported and self.face_confirmed
                and now - self.face_present.last <= FACE_MAX_GAP_SEC and now >= self.guest_cooldown_until):
            self.face_reported = True
            raise GuestHold('Camera Pi phát hiện khuôn mặt khách')

    def run_guarded(self, action):
        """Run a step action; after a guest hold or auto-relocalization, run it again from the start."""
        reloc_retries = 0
        while True:
            try:
                return action()
            except GuestHold as hold:
                self._pause_for_guest(str(hold))
            except LocalizationHold as hold:
                reloc_retries += 1
                if reloc_retries > MAX_RELOCALIZE_RETRIES:
                    raise RuntimeError(
                        f'Mất định vị liên tiếp quá {MAX_RELOCALIZE_RETRIES} lần trên cùng một chặng. '
                        'Kiểm tra bản đồ hoặc đặt lại vị trí robot.'
                    ) from hold
                self._pause_for_relocalize(str(hold))

    def run_route(self, steps, end, continuing=False):
        """Drive steps[index:end]; guest hold or auto-relocalize resumes from where it paused."""
        self.route_resuming = continuing
        resumed = False
        reloc_retries = 0
        last_reloc_index = self.index
        try:
            while True:
                try:
                    if resumed and not self.route_rejoining and self._skip_reached_points(steps, end):
                        return
                    self.follow_route(steps[self.index:end])
                    return
                except GuestHold as hold:
                    # On a drawn route index is the last marker passed. A long
                    # stretch can leave that marker well behind the stopped robot.
                    tracking = self.route_tracking_started or self.route_rejoining
                    self._pause_for_guest(str(hold), steps[self.index])
                    resumed = self.route_resuming = True
                    self.route_rejoining = tracking
                except LocalizationHold as hold:
                    if self.index != last_reloc_index:
                        last_reloc_index = self.index
                        reloc_retries = 0
                    reloc_retries += 1
                    if reloc_retries > MAX_RELOCALIZE_RETRIES:
                        raise RuntimeError(
                            f'Mất định vị liên tiếp quá {MAX_RELOCALIZE_RETRIES} lần trên cùng một đoạn tuyến. '
                            'Kiểm tra bản đồ hoặc đặt lại vị trí robot.'
                        ) from hold
                    was_tracking = bool(getattr(self, 'route_tracking_started', False))
                    self._pause_for_relocalize(str(hold))
                    if was_tracking:
                        resumed = self.route_resuming = True
                        self.route_rejoining = True
        finally:
            self.route_resuming = False
            self.route_rejoining = False
            self.route_tracking_started = False

    def _skip_reached_points(self, steps, end):
        """True when the last point is already within reach, so the route is complete."""
        x, y = self._route_robot_xy()
        while True:
            params = steps[self.index]['params']
            if math.hypot(params['target_x'] - x, params['target_y'] - y) > REACHED_CLEARANCE_M:
                return False
            if self.index == end - 1:
                return True
            self.emit('STEP_COMPLETED')
            self.index += 1
            self.emit('STEP_STARTED', steps[self.index].get('title'))

    def _pause_for_guest(self, cause, route_step=None):
        self.guest_holding = True  # before the goal stops, so a new scan cannot queue another hold
        try:
            self._abandon_goal()
            reason = self._hold_for_guest(cause, route_step)
        finally:
            self.guest_holding = False
            self.guest_cooldown_until = time.monotonic() + self.parallel.get('cooldown_sec', 30)
        self.guest_seq_seen = max(self.guest_seq_seen, self.last_control.get('guest_request_seq') or 0)
        self.emit('GUEST_RESUME', reason)
        self.readiness.update(None, time.monotonic())
        self._wait_navigation_ready()

    def _is_relocalizing(self, *, settle_sec=0.0):
        """True when localization_manager lost lock and is actively auto-relocalizing."""
        loc = getattr(self, 'localization', None)
        plan = getattr(self, 'plan', None) or {}
        map_id = plan.get('map_id')
        if not map_id or not isinstance(loc, dict):
            return False
        if (getattr(self, 'health', None) or {}).get('encoder_fault'):
            return False
        if is_auto_relocalizing(loc, getattr(self, 'loc_at', 0), map_id, time.monotonic()):
            return True
        if settle_sec <= 0.0 or not loc.get('auto_relocalize') or loc.get('map') != map_id:
            return False
        until = time.monotonic() + settle_sec
        while time.monotonic() < until:
            self.spin_idle()
            self.check_control()
            if (getattr(self, 'health', None) or {}).get('encoder_fault'):
                return False
            if is_auto_relocalizing(self.localization, self.loc_at, map_id, time.monotonic()):
                return True
        return False

    def _raise_localization_hold(self, cause):
        raise LocalizationHold(cause)

    def _pause_for_relocalize(self, cause):
        """Pause workflow while localization_manager auto-relocalizes, then resume when LOCALIZED."""
        self.relocalizing_hold = True
        try:
            self._abandon_goal()
            self.emit(
                'STEP_RETRY',
                f'{cause} Tạm dừng workflow để định vị lại bằng LiDAR.',
            )
            deadline = time.monotonic() + RELOCALIZE_WAIT_TIMEOUT_SEC
            localized_wait_since = None
            while True:
                self.spin_idle()
                self.check_control()
                self.check_battery()
                health = getattr(self, 'health', None) or {}
                if health.get('encoder_fault'):
                    raise RuntimeError(health['encoder_fault'])
                reason = self.reason()
                loc = self.localization
                if reason is None and loc.get('motion_allowed') is True:
                    break
                now = time.monotonic()
                if now >= deadline:
                    raise RuntimeError(
                        f'Quá thời gian chờ tự định vị lại ({RELOCALIZE_WAIT_TIMEOUT_SEC:.0f} s): {reason}'
                    )
                if self._is_relocalizing():
                    localized_wait_since = None
                    continue
                if loc.get('map') == self.plan['map_id'] and loc.get('state') == 'LOCALIZED':
                    localized_wait_since = localized_wait_since or now
                    if now - localized_wait_since <= 4.0:
                        continue
                detail = reason or 'Chưa nhận được xác nhận cho phép di chuyển.'
                raise RuntimeError(f'Tự định vị lại thất bại, không thể tiếp tục workflow: {detail}')
        finally:
            self.relocalizing_hold = False
        self.readiness.update(None, time.monotonic())
        self._wait_navigation_ready()
        self.emit('STEP_RETRY', 'Đã xác nhận vị trí. Tiếp tục bước đang thực hiện.')

    def _abandon_goal(self):
        had_goal = self.goal is not None or self.goal_future is not None
        future = self.goal_future
        self.stop_owned_goal()
        handles = [self.goal]
        if future is not None and future.done():
            try:
                handles.append(future.result())
            except Exception:
                pass
        for handle in handles:
            if handle is not None and getattr(handle, 'accepted', False):
                self.finished_goal_ids.add(bytes(handle.goal_id.uuid))
        self.goal = self.goal_future = None
        self._refresh_active_goals()
        if had_goal:
            # stop_owned_goal also broadcasts a cancel-all; it must land before the next goal.
            until = time.monotonic() + CANCEL_SETTLE_SEC
            while time.monotonic() < until:
                self.spin_idle()
                self.check_control()

    def _next_guest_escort(self, command):
        """Stay stopped at the destination. Only accept an explicitly linked, confirmed leg."""
        escort_id = command['id']
        self.emit('GUEST_ESCORT_ARRIVED', escort_id=escort_id, accepts_followup=True)
        deadline = time.monotonic() + ESCORT_ARRIVAL_SPEECH_TIMEOUT_SEC
        while True:
            self.spin_checked()
            current = self.last_control.get('guest_escort') or {}
            if current.get('id') != escort_id:
                if (current.get('previous_id') == escort_id and command.get('hold_id')
                        and current.get('hold_id') == command['hold_id'] and current.get('id')):
                    return current
                return None
            if current.get('finish_wait'):
                return None
            if current.get('arrival_spoken'):
                if 'wait_until' not in current:  # Older controller with a single destination.
                    self.wait(command['arrival_wait_sec'])
                    return None
                if time.time() >= current['wait_until']:
                    return None
            elif time.monotonic() >= deadline:
                return None

    def _run_guest_escort(self, command, route_step):
        result = 'COMPLETED'
        target = route_step['params']
        first_leg = True
        while True:
            escort_id = command['id']
            self.escort_cancellable = escort_id
            try:
                self.check_escort_cancel()
                self._wait_navigation_ready()
                # The last stop may be near a different route segment. Keep the original return point.
                if first_leg and self.route_tracking_started and self.index + 1 < route_segment_end(self.plan['steps'], self.index):
                    leg = route_pose_targets(self.plan['steps'][self.index:self.index + 2])
                    target = leg[0]
                    target['target_x'], target['target_y'] = route_rejoin_xy(leg, self._route_robot_xy())
                first_leg = False
                self._wait_action_server(self.client, '/navigate_to_pose')
                self.emit('GUEST_ESCORT_STARTED', escort_id=escort_id)
                self.run_guarded(lambda: self.move(command['target']))
            except EscortStopped:
                result = 'CANCELLED'
                self.escort_cancellable = None
                self._abandon_goal()
                break
            finally:
                self.escort_cancellable = None
            if 'arrival_wait_sec' not in command:
                break
            next_leg = self._next_guest_escort(command)
            if not next_leg:
                break
            command = next_leg
        self.emit('GUEST_ESCORT_RETURNING', escort_id=escort_id, escort_result=result)
        if result == 'COMPLETED' and 'arrival_wait_sec' not in command:
            self.wait(ESCORT_ARRIVAL_SEC)
        # Re-enter via Nav2 so we never follow a straight segment from an off-route destination.
        self._wait_navigation_ready()
        self.escort_return_id = escort_id
        try:
            self.run_guarded(lambda: self._approach_route_entry(
                target, time.monotonic() + target.get('timeout_sec', 120)))
        finally:
            self.escort_return_id = None
        self.emit('GUEST_ESCORT_FINISHED', escort_id=escort_id, escort_result=result)
        return 'Đã quay lại tuyến sau khi dẫn đường'

    def _hold_for_guest(self, cause, route_step=None):
        """Stand still for a guest. Cancel and lease checks still apply.

        While the screen renews the hold, the absence of a face cannot release it.
        Camera and timeout checks are fallbacks when there is no live screen renewal.
        """
        limit = max(self.parallel.get('max_hold_sec', 600), int(NO_FACE_LEAVE_SEC))
        idle = max(self.parallel.get('no_interaction_sec', 300), int(NO_FACE_LEAVE_SEC))
        hold_id = uuid4().hex
        route_step_id = route_step['params'].get('source_route_step_id') if route_step else None
        self.emit('GUEST_HOLD', cause, guest_hold_id=hold_id,
                  escort_hold_id=hold_id if route_step is not None else None, escort_route_step_id=route_step_id)
        started = time.monotonic()
        first_deadline = time.time() + idle
        face_seen = self.last_face_at is not None and started - self.last_face_at <= FACE_MAX_GAP_SEC
        done_at = None
        while True:
            self.spin_idle()
            self.check_control()
            self.check_battery()
            command = self.last_control.get('guest_escort')
            if route_step is not None and command and command.get('hold_id') == hold_id:
                return self._run_guest_escort(command, route_step)
            now = time.monotonic()
            elapsed = now - started
            face_seen = face_seen or (self.last_face_at is not None and self.last_face_at >= started)
            # A delayed control file may belong to an earlier stop on the same run.
            matches = self.last_control.get('guest_hold_id') == hold_id
            if done_at is None and matches and self.last_control.get('guest_done'):
                done_at = now
            if done_at is not None:
                if now - done_at >= (FACE_LEAVE_SEC if face_seen else 0):
                    return 'Kết thúc trò chuyện'
                continue
            renewed = self.last_control.get('guest_hold_until') if matches else None
            wall_now = time.time()
            if isinstance(renewed, (int, float)) and not isinstance(renewed, bool) and renewed > wall_now:
                continue
            if elapsed >= limit:
                return f'Hết thời gian giữ tối đa {limit} giây'
            vision_live = self.last_vision_at is not None and now - self.last_vision_at <= 2 * FACE_MAX_GAP_SEC
            if face_seen and vision_live:
                if now - self.last_face_at >= NO_FACE_LEAVE_SEC:
                    return f'{NO_FACE_LEAVE_SEC:.0f} giây không còn thấy khuôn mặt'
                continue
            if wall_now >= first_deadline:
                return f'Hết {idle} giây không tương tác'
