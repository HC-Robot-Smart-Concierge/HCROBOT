"""Pi YOLO service and its MQTT link (no ROS, camera or model). Run with --noconftest."""
import io
import json
from pathlib import Path
import sys
from types import SimpleNamespace as NS

import pytest

ROBOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROBOT / 'scripts'), str(ROBOT / 'ros2_configs')]
import person_vision as vision  # noqa: E402
from vision_mqtt import vision_message  # noqa: E402


def part(data, boundary=b'--frame'):
    return boundary + b'\r\nContent-Type: image/jpeg\r\nContent-Length: ' + str(len(data)).encode() + b'\r\n\r\n' + data + b'\r\n'


def test_reads_consecutive_mjpeg_parts_even_with_newlines_in_jpeg():
    stream = io.BytesIO(part(b'a\r\n\r\nb') + part(b'second'))
    assert vision.read_jpeg_part(stream) == b'a\r\n\r\nb'
    assert vision.read_jpeg_part(stream) == b'second'


@pytest.mark.parametrize('raw,error', [(b'', EOFError), (part(b'abcd')[:-5], EOFError),
                                       (b'Content-Length: 0\r\n\r\n', ValueError)])
def test_bad_stream_is_rejected(raw, error):
    with pytest.raises(error):
        vision.read_jpeg_part(io.BytesIO(raw))


@pytest.mark.parametrize('health,fresh', [
    ({'frame_age_s': .2}, True), ({'frame_age_s': 1.5}, False), ({'frame_age_s': None}, False),
    ({'status': 'ok'}, False), ({'frame_age_s': True}, False), (None, False),
])
def test_only_a_recent_sensor_frame_counts(health, fresh):
    assert vision.camera_frame_is_fresh(health) is fresh


class VisionLink:
    def __init__(self):
        self.requested = False
        self.sent = []

    def vision_requested(self, now):
        return self.requested

    def publish_persons(self, payload):
        self.sent.append(payload)


class Reader:
    def __init__(self):
        self.enabled = NS(value=False, is_set=lambda: self.enabled.value,
                          set=lambda: setattr(self.enabled, 'value', True),
                          clear=lambda: setattr(self.enabled, 'value', False))
        self.jpeg = b'jpeg'

    def take(self, _now):
        return self.jpeg


class Detector:
    is_ready = True
    calls = 0
    error = None

    def detect(self, _frame):
        self.calls += 1
        if self.error:
            raise self.error
        return [{'id': 1, 'confidence': .9, 'bbox': {'x': 0, 'y': 0, 'width': 10, 'height': 10}}]


def make_loop(age=.1):
    link, reader, detector = VisionLink(), Reader(), Detector()
    health = {'frame_age_s': age}
    loop = vision.VisionLoop(link, reader, detector, lambda *_: (12.0, [5.0, 20.0]),
                             lambda _jpeg: NS(shape=(480, 640, 3)), lambda: health, 70.0)
    return loop, link, reader, detector, health


def subscribe(link):
    link.requested = True


def test_yolo_does_not_run_without_a_subscriber():
    loop, link, reader, detector, _ = make_loop()
    assert loop.tick(10.0) == vision.IDLE_SLEEP_SEC
    assert detector.calls == 0 and link.sent == [] and reader.enabled.is_set() is False


def test_subscriber_receives_person_with_direction():
    loop, link, _, detector, _ = make_loop()
    subscribe(link)
    loop.tick(10.0)
    payload = link.sent[0]
    assert detector.calls == 1
    assert payload['mode'] == 'YOLO' and payload['persons'][0]['fov_sector_deg'] == [5.0, 20.0]


def test_placeholder_camera_is_reported_failed_instead_of_no_person():
    loop, link, _, detector, _ = make_loop(age=9.0)
    subscribe(link)
    loop.tick(10.0)
    assert detector.calls == 0 and link.sent[0]['mode'] == 'FAILED'


def test_missing_model_is_reported_failed():
    loop, link, _, detector, _ = make_loop()
    detector.is_ready = False
    subscribe(link)
    loop.tick(10.0)
    assert link.sent[0]['mode'] == 'FAILED'


def test_inference_error_is_reported_and_service_survives():
    loop, link, _, detector, _ = make_loop()
    detector.error = RuntimeError('boom')
    subscribe(link)
    loop.tick(10.0)
    assert link.sent[0]['mode'] == 'FAILED'
    detector.error = None
    loop.tick(11.0)
    assert link.sent[-1]['mode'] == 'YOLO'


def test_frames_stopping_is_reported_failed():
    loop, link, reader, _, _ = make_loop()
    subscribe(link)
    loop.tick(10.0)
    reader.jpeg = None
    subscribe(link)
    loop.tick(10.5)
    assert link.sent[-1]['mode'] == 'YOLO'
    subscribe(link)
    loop.tick(11.2)
    assert link.sent[-1]['mode'] == 'FAILED'


def test_link_publishes_only_detection_packets():
    message = vision_message(json.dumps({'type': 'person_detections', 'mode': 'YOLO', 'persons': []}).encode())
    assert json.loads(message) == {'mode': 'YOLO', 'persons': []}
    for packet in (b'not json', b'\xff', b'[]', b'{"type":"pi_status"}'):
        assert vision_message(packet) is None
