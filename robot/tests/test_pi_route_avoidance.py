"""Pi's real mission, local planner and Nav2 adapter with in-memory ROS actions."""
from concurrent.futures import Future
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import sys
import time
from types import SimpleNamespace as NS
from unittest.mock import Mock

import pytest

CONFIG = Path(__file__).resolve().parents[1] / "ros2_configs"
sys.path.insert(0, str(CONFIG))
import pi_mission  # noqa: E402
from pi_mission import PiMission, free_cell  # noqa: E402
from pi_route_avoidance import timings  # noqa: E402


def grid():
    origin = NS(position=NS(x=0, y=0), orientation=NS(x=0, y=0, z=0, w=1))
    return NS(info=NS(width=100, height=60, resolution=.05, origin=origin), data=[0]*6000,
              header=NS(frame_id="map"))


def obstacle(g, value=99, *, full=False):
    # As in the real global costmap, the hard obstacle is inside a padded ring.
    for row in range(60) if full else range(25, 36):
        for col in range(28, 39):
            g.data[100*row + col] = 100 if value == 99 and row == 30 and col == 33 else value


class Action:
    def __init__(self, *_):
        self.goals = []
        self.ready = True

    def server_is_ready(self):
        return self.ready

    def send_goal_async(self, goal):
        self.goals.append(goal)
        self.result, self.cancel = Future(), Future()
        self.handle = NS(accepted=True, goal_id=NS(uuid=bytes([len(self.goals)])),
                         get_result_async=lambda: self.result, cancel_goal_async=Mock(return_value=self.cancel))
        pending = Future()
        pending.set_result(self.handle)
        return pending

    def finish(self, status=4, code=0):
        self.result.set_result(NS(status=status, result=NS(error_code=code)))


def adapter(monkeypatch):
    result = NS(NO_VALID_CONTROL=106, FAILED_TO_MAKE_PROGRESS=105, PATIENCE_EXCEEDED=104)
    mocks = {
        "action_msgs.msg": dict(GoalStatus=NS(STATUS_SUCCEEDED=4, STATUS_CANCELED=5, STATUS_ABORTED=6)),
        "geometry_msgs.msg": dict(PoseStamped=lambda: NS(header=NS(), pose=NS(position=NS(), orientation=NS()))),
        "nav2_msgs.action": dict(FollowPath=NS(Goal=NS, Result=result), NavigateToPose=NS(Goal=NS)),
        "nav_msgs.msg": dict(OccupancyGrid=object, Path=lambda: NS(header=NS())),
        "rclpy.action": dict(ActionClient=Action), "std_msgs.msg": dict(String=object),
    }
    for k, attrs in mocks.items():
        monkeypatch.setitem(sys.modules, k, NS(**attrs))
    spec = spec_from_file_location("pi_nav_adapter_test", CONFIG / "pi_nav2.py")
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.LocalNav2


@pytest.fixture
def sim(monkeypatch, tmp_path):
    clock = NS(now=100.0)
    monkeypatch.setattr(pi_mission, "time", NS(monotonic=lambda: clock.now, time=time.time))
    link = Mock(robot_id="sim", connected=True, nav_session=None, stop_pending=False, stop_ack_at=0)
    node = Mock(pi_ws_connected=True, has_prev_encoder_ticks=True, last_scan_points=400, speed_mask=grid(),
                mqtt_cmd=link, last_clearances=dict(left=80, right=90, front=100, turn=50),
                pi_status=dict(nav_session="s", controller="pi", sonar_age=.02,
                               sonar=dict(front=100, rear=100, left=80, right=90),
                               thresholds=dict(forward=45, turn_clearance=25, left=18, right=18)))
    node.encoder_guard.valid = True
    nav = adapter(monkeypatch)(node, "lab", None)
    nav.static(grid())
    nav.mask(grid())
    nav.costmap = grid()
    nav.pose = [1.025, 1.525, 0]
    runner = PiMission(tmp_path / "m.db", link, nav, "lab", "v1")
    node.get_logger().error.side_effect = AssertionError

    def brake(*, brake_only=False):
        assert link.nav_session is None
        link.stop_ack_at = clock.now

    node.on_nav_cancel.side_effect = brake
    points = [dict(x=x, y=1.525, yaw=0) for x in (1.025, 3.025, 1.025)]
    msg = dict(robot_id="sim", action="follow_route", cmd_id="one", ts=time.time(),
               payload=dict(route_id="tour", map_id="lab", map_version="v1", points=points,
                            repeat_count=2, session="s", mission_id="a"*32))

    def tick(dt=0, sensors=True):
        clock.now += dt
        node.pi_motion = ("stop", clock.now)
        node.last_scan_time = node.last_encoder_time = node.pi_status_time = clock.now
        if sensors:
            nav.loc_at = nav.cost_at = clock.now
        runner.tick()

    def start():
        runner.enqueue(msg)
        tick()
        tick()
        nav.client.finish()
        tick()
        tick()

    yield NS(nav=nav, node=node, clock=clock, link=link, runner=runner, tick=tick, start=start, msg=msg)
    runner.close()


def test_undervoltage_brakes_and_preserves_route_without_auto_resume(sim):
    sim.start()
    before = sim.runner.latest["progress"].copy()
    sim.node.pi_status["undervoltage_now"] = True
    sim.tick(.1)
    assert sim.runner.latest["state"] == "INTERRUPTED"
    assert sim.runner.latest["detail"] == "undervoltage"
    assert sim.runner.latest["progress"] == before
    assert not sim.link.nav_session
    sim.node.on_nav_cancel.assert_called()
    assert sim.nav.blocked(sim.clock.now) == "undervoltage"
    sim.node.pi_status["undervoltage_now"] = False
    sim.tick(35)
    assert not sim.link.nav_session and sim.runner.latest["state"] == "INTERRUPTED"


def test_timed_detour_rejoins_same_leg_and_keeps_lap(sim):
    nav, runner = sim.nav, sim.runner
    obstacle(nav.costmap)
    sim.start()
    assert not sim.link.nav_session and not nav.follow.goals
    assert runner.guard.phase == "observing"
    sim.tick(4.99)
    assert runner.guard.phase == "observing"
    sim.tick(.01)
    assert runner.guard.phase == "checking"
    sim.tick(9.99)
    assert not nav.follow.goals and runner.guard.job is None
    sim.tick(.01)
    assert runner.guard.phase == "planning"
    assert runner.guard.job.result(timeout=2)
    sim.tick(.05)
    assert runner.guard.phase == "detouring" and not sim.link.nav_session
    points = [p.pose.position for p in nav.follow.goals[0].path.poses]
    assert all(free_cell(nav.costmap, p.x, p.y) for p in points)
    assert any(abs(p.y - 1.525) > .25 for p in points)
    assert (points[-1].x, points[-1].y) == pytest.approx((3.025, 1.525))
    assert runner.latest["progress"] == dict(lap=1, point_index=1)
    sim.tick(.1)
    assert sim.link.nav_session == "s"
    obstacle(nav.costmap, 0)
    nav.pose = [3.025, 1.525, 0]
    nav.follow.finish()
    sim.tick(.1)
    assert runner.latest["progress"] == dict(lap=1, point_index=2)
    assert len(nav.follow.goals) == 2 and runner.guard.phase is None


def test_live_stop_waits_for_both_cancel_and_brake_then_clear_path(sim):
    sim.start()
    nav, runner = sim.nav, sim.runner
    action = nav.follow
    assert sim.link.nav_session == "s"
    nav.pose[0] += .20
    obstacle(nav.costmap)
    sim.tick(.05)
    action.handle.cancel_goal_async.assert_called_once()
    assert sim.link.nav_session is None
    obstacle(nav.costmap, 0)
    action.finish(5)
    sim.tick(.5)
    assert len(action.goals) == 1
    action.cancel.set_result(NS(return_code=0, goals_canceling=[action.handle]))
    sim.link.stop_pending = True
    sim.tick(1.1)
    assert len(action.goals) == 1
    sim.link.stop_pending = False
    sim.tick(.1)
    sim.tick(1.1)
    assert len(action.goals) == 2 and sim.link.nav_session is None
    assert action.goals[-1].path.poses[0].pose.position.x == pytest.approx(1.225)
    sim.tick(.1)
    assert sim.link.nav_session == "s" and runner.guard.phase is None


@pytest.mark.parametrize("case", ["wall", "unknown", "side", "new_keepout", "new_obstacle", "pose_jump"])
def test_no_route_holds_and_reports_instead_of_timing_out(sim, case):
    nav, runner = sim.nav, sim.runner
    obstacle(nav.costmap, full=case == "wall")
    if case == "side":
        sim.node.pi_status["sonar"]["left"] = None
    sim.start()
    sim.tick(5)
    sim.tick(10)
    if runner.guard.job:
        runner.guard.job.result(timeout=2)
    if case == "unknown":
        obstacle(nav.static_map, -1, full=True)
    if case == "new_keepout":
        obstacle(nav.keepout, full=True)
    if case == "new_obstacle":
        obstacle(nav.costmap, full=True)
    if case == "pose_jump":
        nav.pose[1] += .45
    sim.tick(.1)
    assert runner.guard.phase == "waiting"
    status = sim.link.publish_event.call_args.args[1]
    assert status["avoidance"]["phase"] == "waiting"
    assert status["progress"]["point_index"] == 1
    sim.tick(121)
    assert runner.latest["state"] == "RUNNING"
    assert sim.link.nav_session is None and not nav.follow.goals
    sim.node.pi_status["nav_session"] = "operator-stop"
    sim.tick()
    assert runner.latest["state"] == "CANCELED"
    assert runner.guard is None and not nav.follow.goals


@pytest.mark.parametrize("case", ["stop", "sensor", "missing_ack", "cancel_timeout", "wrong_goal", "control"])
def test_cannot_resume_on_lost_authority_or_unconfirmed_stop(sim, case):
    sim.start()
    action = sim.nav.follow
    obstacle(sim.nav.costmap)
    sim.tick(.1)
    if case != "cancel_timeout":
        handle = NS(goal_id=NS(uuid=b"another")) if case == "wrong_goal" else action.handle
        action.cancel.set_result(NS(return_code=0, goals_canceling=[handle]))
        action.finish(5)
    if case == "stop":
        sim.node.pi_status["nav_session"] = "new"
    if case == "control":
        sim.node.pi_status["controller"] = "wsl"
    if case == "missing_ack":
        sim.link.stop_ack_at = 0
    obstacle(sim.nav.costmap, 0)
    sim.tick(5, sensors=case != "sensor")
    assert sim.runner.latest["state"] in ("CANCELED", "FAILED")
    assert not sim.link.nav_session and len(action.goals) == 1


def test_action_collision_and_external_cancel_are_distinct(sim):
    sim.start()
    sim.nav.follow.finish(6, 106)
    sim.tick()
    assert sim.runner.guard.phase == "observing"
    sim.tick(.1)
    sim.tick(1.1)
    sim.tick()
    sim.nav.follow.finish(5)
    sim.tick()
    assert sim.runner.latest["state"] == "CANCELED"
    assert not sim.link.nav_session


def test_new_obstacle_on_detour_does_not_create_a_detour_of_a_detour(sim):
    nav, runner = sim.nav, sim.runner
    obstacle(nav.costmap)
    sim.start()
    sim.tick(5)
    sim.tick(10)
    assert runner.guard.job.result(timeout=2)
    sim.tick(.1)
    sim.tick(.1)
    assert sim.link.nav_session == "s" and runner.guard.phase == "detouring"
    obstacle(nav.costmap, full=True)
    sim.tick(.1)
    assert not sim.link.nav_session
    nav.follow.cancel.set_result(NS(return_code=0, goals_canceling=[nav.follow.handle]))
    nav.follow.finish(5)
    sim.tick(1)
    sim.tick(5)
    sim.tick(10)
    assert runner.guard.phase == "waiting" and runner.guard.job is None
    assert len(nav.follow.goals) == 1
    obstacle(nav.costmap, 0, full=True)
    sim.tick(.1)
    sim.tick(1.1)
    assert len(nav.follow.goals) == 2 and runner.guard.phase == "detouring"
    sim.tick(.1)
    # Even a false Nav2 success cannot skip the required endpoint.
    nav.follow.finish()
    sim.tick()
    assert runner.latest["detail"] == "leg_not_reached"
    assert runner.latest["progress"] == dict(lap=1, point_index=1)


def test_stop_during_planning_discards_the_computed_path(sim):
    obstacle(sim.nav.costmap)
    sim.start()
    sim.tick(5)
    sim.tick(10)
    assert sim.runner.guard.job.result(timeout=2)
    sim.node.pi_status["nav_session"] = "new"
    sim.tick(.1)
    assert sim.runner.latest["state"] == "CANCELED"
    assert not sim.nav.follow.goals and not sim.link.nav_session


def test_detour_rejected_when_a_keepout_is_beside_the_line_within_body_radius(sim):
    obstacle(sim.nav.costmap)
    sim.start()
    sim.tick(5)
    sim.tick(10)
    path, _ = sim.runner.guard.job.result(timeout=2)
    x, y, *_ = max(path, key=lambda p: abs(p[1] - 1.525))
    row = int(y / .05) + (2 if y > 1.525 else -2)
    sim.nav.keepout.data[100 * row + int(x / .05)] = 100
    assert all(free_cell(sim.nav.keepout, p[0], p[1]) for p in path)
    sim.tick(.05)
    assert sim.runner.guard.phase == "waiting" and not sim.nav.follow.goals


def test_sonar_stop_zone_prevents_a_detour_even_when_lidar_path_looks_clear(sim):
    sim.node.pi_status["sonar"]["front"] = 20
    sim.start()
    sim.tick(5)
    sim.tick(10)
    assert sim.runner.guard.phase == "waiting" and not sim.nav.follow.goals
    sim.node.pi_status["sonar"]["front"] = 100
    sim.tick(.1)
    sim.tick(1.1)
    assert len(sim.nav.follow.goals) == 1 and sim.runner.guard.phase is None


def test_local_telemetry_period_does_not_cause_periodic_false_brakes(sim):
    sim.start()
    sim.node.pi_status_time = sim.clock.now - .51
    assert not sim.runner.guard.obstructed(sim.clock.now)
    sim.node.pi_status_time = sim.clock.now - 1.1
    assert sim.runner.guard.obstructed(sim.clock.now)
    sim.node.pi_status["sonar_age"] = .7
    sim.tick(.01)
    assert sim.runner.latest["detail"] == "safety_offline"
    assert not sim.link.nav_session


def test_restart_during_wait_keeps_checkpoint_and_requires_new_confirmation(sim):
    obstacle(sim.nav.costmap)
    sim.start()
    sim.tick(5)
    path = sim.runner.db.execute("PRAGMA database_list").fetchone()[2]
    sim.runner.close()
    sim.runner = PiMission(path, sim.link, sim.nav, "lab", "v1")
    try:
        obstacle(sim.nav.costmap, 0)
        sim.runner.tick()
        assert sim.runner.latest["state"] == "INTERRUPTED"
        assert sim.runner.latest["progress"] == dict(lap=1, point_index=1)
        assert not sim.nav.follow.goals and not sim.link.nav_session
    finally:
        sim.runner.close()


def test_static_wall_prevents_even_the_initial_approach(sim):
    obstacle(sim.nav.static_map)
    sim.runner.enqueue(sim.msg)
    sim.tick()
    assert not sim.nav.client.goals and not sim.nav.follow.goals
    assert sim.link.publish_event.call_args_list[0].args[1]["detail"] == "unsafe_leg"


def test_delays_must_be_positive_ordered_and_bounded(monkeypatch):
    monkeypatch.setenv("HCROBOT_PI_OBSERVE_SEC", "7")
    monkeypatch.setenv("HCROBOT_PI_DETOUR_SEC", "18")
    assert timings() == (7, 18)
    monkeypatch.setenv("HCROBOT_PI_DETOUR_SEC", "5")
    with pytest.raises(ValueError):
        timings()
