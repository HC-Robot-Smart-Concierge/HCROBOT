import sys
import time
from pathlib import Path
from types import SimpleNamespace as NS
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'ros2_configs'))
from workflow_navigation_logic import readiness_reason, goal_cell_allowed, route_segment_end, route_pose_targets, route_window_end
from workflow_battery import BatteryBranchMixin, LowBattery, nearest_charger
from workflow_guest_hold import GuestHold, GuestHoldMixin


def test_route_grouping_respects_distinct_step_occurrences_and_branch_boundaries():
    def move(group, **extra):
        return {'type': 'MOVE', 'params': {'source_route_id': 'same-route', 'source_route_step_id': group, **extra}}
    steps = [move('a'), move('a'), move('b'), move('b', next_step_id='END'), move('b')]
    assert route_segment_end(steps, 0) == 2
    assert route_segment_end(steps, 2) == 4
    assert route_segment_end([{'type': 'MOVE', 'params': {}}], 0) == 0
    assert route_segment_end([{'type': 'WAIT', 'params': {}}], 0) == 0


def test_closed_route_keeps_return_leg_and_tangents_without_mutating_saved_yaws():
    points = [(0, 0), (1, 0), (1, 1), (0, 0)]
    steps = [{'params': dict(target_x=x, target_y=y, target_yaw=.5)} for x, y in points]
    targets = route_pose_targets(steps)
    assert [(p['target_x'], p['target_y']) for p in targets] == points
    assert targets[0]['target_yaw'] == 0
    assert targets[1]['target_yaw'] == pytest.approx(1.5707963267948966)
    assert targets[-1]['target_yaw'] == .5
    assert all(step['params']['target_yaw'] == .5 for step in steps)


def test_route_windows_do_not_accept_coincident_loop_finish_early():
    targets = [dict(target_x=x, target_y=y) for x, y in [(0, 0), (1, 0), (1, 1), (0, 0)] * 2]
    assert route_window_end(targets, 0, (0, 0)) == 3
    # Near point B, extend through C to A, rather than finishing the first window at C.
    assert route_window_end(targets[:4], 2, (1, 0)) == 4
    assert route_window_end([targets[0], targets[0]], 0, (0, 0)) == 0


def test_ready_requires_matching_map_fresh_localization_and_measured_encoders():
    loc = {'state': 'LOCALIZED', 'map': 'room'}
    health = {'pi_ws_connected': True, 'lidar_live': True, 'encoder_valid': True, 'last_encoder_age_sec': .1}
    assert readiness_reason(loc, 10, health, 10, 'room', 11) is None
    assert readiness_reason(loc, 10, health, 10, 'other', 11)
    assert readiness_reason(loc, 10, health, 10, 'room', 14)
    assert readiness_reason({**loc, 'state': 'LOCALIZATION_LOST'}, 10, health, 10, 'room', 11)
    for patch in ({'encoder_valid': False}, {'last_encoder_age_sec': 2},
                  {'lidar_live': False}, {'pi_ws_connected': False}):
        assert readiness_reason(loc, 10, {**health, **patch}, 10, 'room', 11)


def test_goal_cannot_be_outside_unknown_or_lethal_costmap_cell():
    origin = NS(position=NS(x=0, y=0), orientation=NS(x=0, y=0, z=0, w=1))
    grid = NS(info=NS(width=2, height=2, resolution=1, origin=origin), data=[0, -1, 100, 99])
    assert goal_cell_allowed(grid, .5, .5)
    assert goal_cell_allowed(grid, 1.5, 1.5)
    for x, y in [(1.5, .5), (.5, 1.5), (-.01, .5), (2, .5)]:
        assert not goal_cell_allowed(grid, x, y)


def test_transient_readiness_issue_does_not_abort_the_run():
    from workflow_navigation_logic import ReadinessDebouncer
    gate = ReadinessDebouncer(grace_sec=2.0)
    assert gate.update(None, 10.0) is None
    # one stale encoder sample / brief localization flicker: tolerated, then recovers
    assert gate.update('Dữ liệu encoder đã cũ.', 10.0) is None
    assert gate.update('Dữ liệu encoder đã cũ.', 11.5) is None
    assert gate.update(None, 11.6) is None
    # the timer restarts after recovery
    assert gate.update('Robot chưa định vị hoặc đã mất định vị.', 12.0) is None
    assert gate.update('Robot chưa định vị hoặc đã mất định vị.', 13.9) is None


def test_persistent_readiness_issue_aborts_after_grace():
    from workflow_navigation_logic import ReadinessDebouncer
    gate = ReadinessDebouncer(grace_sec=2.0)
    gate.update('Dữ liệu encoder đã cũ.', 10.0)
    # a different issue in the same unhealthy stretch keeps the clock running
    assert gate.update('ENCODER_M1_M2_DISAGREEMENT', 11.0) is None
    assert gate.update('ENCODER_M1_M2_DISAGREEMENT', 12.0) == 'ENCODER_M1_M2_DISAGREEMENT'


def test_wrong_map_aborts_immediately():
    from workflow_navigation_logic import ReadinessDebouncer
    reason = 'Map đang định vị không khớp map của workflow.'
    assert ReadinessDebouncer().update(reason, 10.0) == reason


def test_waypoint_move_does_not_read_charger_position():
    def unavailable_pose():
        pytest.fail('A fixed waypoint should not query the charger selection pose')

    waypoint = {'target_type': 'WAYPOINT', 'target_x': 0.16, 'target_y': 1.12}
    assert nearest_charger(waypoint, unavailable_pose) is waypoint
    candidates = {'charger_candidates': [{'target_x': 0.0, 'target_y': 0.0}, {'target_x': 3.0, 'target_y': 4.0}]}
    assert nearest_charger(candidates, lambda: (3.0, 3.0))['target_x'] == 3.0


@pytest.mark.parametrize('route_step', [None, {'params': {'source_route_step_id': 'route'}}])
def test_guest_hold_ignores_stale_control_even_after_two_seconds(monkeypatch, route_step):
    clock = NS(now=0)
    monkeypatch.setattr('workflow_guest_hold.time', NS(monotonic=lambda: clock.now, time=lambda: clock.now))

    class Worker(GuestHoldMixin):
        def emit(self, kind, message, **extra):
            assert kind == 'GUEST_HOLD'
            self.hold_id = extra['guest_hold_id']
            assert self.hold_id
            assert extra['escort_hold_id'] == (self.hold_id if route_step else None)

        def spin_idle(self):
            clock.now += 1
            assert clock.now <= 6

        def check_control(self):
            self.last_control = {'guest_done': True}
            if clock.now != 4:  # A control file with no ID must not release the robot either.
                self.last_control['guest_hold_id'] = 'old' if clock.now < 5 else self.hold_id

        def check_battery(self):
            pass

    worker = Worker()
    worker.setup_guest_hold({'config': {'parallel': {'enabled': True}}})
    assert worker._hold_for_guest('guest', route_step) == 'Kết thúc trò chuyện'
    assert clock.now == 5


def test_battery_branch_preempts_guest_hold_at_configured_threshold():
    class Worker(GuestHoldMixin, BatteryBranchMixin):
        def _abandon_goal(self):
            pass

        def emit(self, kind, message=None, **_extra):
            events.append(kind)

        def spin_idle(self):
            pass

        def check_control(self):
            self.last_control = {'battery_percent': next(readings), 'battery_at': time.time()}

    events = []
    readings = iter([35, 34])
    worker = Worker()
    worker.plan = {'steps': []}
    worker.setup_guest_hold({'config': {'parallel': {'enabled': True}}})
    worker.setup_battery_branch({'config': {'event_branches': [
        {'event': 'LOW_BATTERY', 'threshold_percent': 35, 'next_step_id': 'END'},
    ]}})

    with pytest.raises(LowBattery) as low:
        worker._pause_for_guest('guest')
    assert low.value.percent == 34 and not worker.guest_holding
    worker.run_battery_branch(low.value)
    worker.check_battery()
    assert events == ['GUEST_HOLD', 'EVENT_TRIGGERED', 'COMPLETED']


def test_pi_guest_detection_uses_the_active_wired_screen_node():
    worker = GuestHoldMixin()
    worker.setup_guest_hold({
        'config': {'parallel': {'enabled': True}},
        'lanes': {'guest': [{'type': 'GREET'}, {'type': 'RECOMMEND'}]},
    })
    worker.last_control = {'guest_request_seq': 1, 'guest_request_step_id': 'previous-ad'}
    worker.check_guest_interrupt()
    assert worker.guest_seq_seen == 1

    worker.last_control['guest_screen_step_id'] = 'wired-ad'
    worker.last_control['guest_request_seq'] = 2
    worker.check_guest_interrupt()
    worker.last_control.update(guest_request_seq=3, guest_request_step_id='wired-ad', guest_request_source='PI_CAMERA')
    with pytest.raises(GuestHold, match='camera Pi'):
        worker.check_guest_interrupt()
    worker.last_control.update(guest_request_seq=4, guest_request_source='PHONE_CAMERA')
    with pytest.raises(GuestHold, match='camera điện thoại dự phòng'):
        worker.check_guest_interrupt()

    worker.face_confirmed = True
    worker.face_present.last = time.monotonic()
    worker.last_control['guest_screen_step_id'] = None
    worker.check_guest_interrupt()
    worker.last_control['guest_screen_step_id'] = 'wired-ad'
    with pytest.raises(GuestHold, match='Camera Pi'):
        worker.check_guest_interrupt()
