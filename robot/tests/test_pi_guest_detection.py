import json
from pathlib import Path
import sys
from threading import Event
from types import SimpleNamespace

import pytest

ROBOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROBOT / 'ros2_configs'))
sys.path.insert(0, str(ROBOT / 'scripts'))

import workflow_guest_hold
from person_vision import VisionLoop
from vision_mqtt import vision_message
from workflow_guest_hold import GuestHold, GuestHoldMixin


@pytest.fixture
def guest(monkeypatch):
    clock = SimpleNamespace(now=0.0)
    monkeypatch.setattr(workflow_guest_hold, 'time', SimpleNamespace(monotonic=lambda: clock.now))
    executor = GuestHoldMixin()
    executor.setup_guest_hold({'config': {'parallel': {'enabled': True}},
                               'lanes': {'guest': [{'type': 'COMMUNICATE'}]}})
    executor.on_route = True

    def receive(at, payload):
        clock.now = at
        executor.on_person_detections(SimpleNamespace(data=json.dumps(payload)))

    return executor, receive, clock


def test_guest_trigger_requires_confirmed_face_from_pi(guest):
    executor, receive, _ = guest
    executor.last_control["guest_screen_step_id"] = "reception"
    receive(0, {'mode': 'YOLO', 'persons': [{'confidence': 0.99}]})
    executor.check_guest_interrupt()
    receive(0.4, {'pi_face_detected': False})
    executor.check_guest_interrupt()
    receive(0.6, {'pi_face_detected': True})
    executor.check_guest_interrupt()
    receive(1.0, {'pi_face_detected': True})
    with pytest.raises(GuestHold, match='Camera Pi'):
        executor.check_guest_interrupt()
    executor.check_guest_interrupt()


def test_camera_failure_or_stale_packet_does_not_open_guest_branch(guest):
    executor, receive, clock = guest
    executor.last_control["guest_screen_step_id"] = "reception"
    receive(0, {'pi_face_detected': True})
    receive(0.4, {'pi_face_detected': True})
    clock.now = 2.0
    executor.check_guest_interrupt()
    receive(2.1, {'pi_face_detected': True})
    receive(2.5, {'pi_face_detected': True})
    receive(2.6, {'mode': 'FAILED', 'pi_face_detected': None})
    executor.check_guest_interrupt()


def test_confirmed_face_only_applies_while_following_configured_route(guest):
    executor, receive, _ = guest
    executor.on_route = False
    receive(0, {'pi_face_detected': True})
    receive(0.4, {'pi_face_detected': True})
    executor.check_guest_interrupt()
    executor.on_route = True
    executor.parallel = None
    executor.check_guest_interrupt()


@pytest.mark.parametrize('camera_age, expected_face', [(0.0, True), (4.0, None)])
def test_pi_vision_packet_crosses_existing_bridge_without_yolo(camera_age, expected_face):
    outgoing = []
    link = SimpleNamespace(vision_requested=lambda now: True, publish_persons=outgoing.append)
    reader = SimpleNamespace(enabled=Event(), take=lambda _now: b'camera-frame')
    frame = SimpleNamespace(shape=(240, 320, 3))
    loop = VisionLoop(link, reader, SimpleNamespace(is_ready=False), None, lambda _jpeg: frame,
                      lambda: {'frame_age_s': camera_age}, 70.0, lambda _frame: True)

    loop.tick(1.0)

    result = json.loads(vision_message(json.dumps(outgoing[0]).encode()))
    assert result['pi_face_detected'] is expected_face
