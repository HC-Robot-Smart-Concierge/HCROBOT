#!/usr/bin/env python3
"""
Camera Stream Server (WebRTC + MJPEG) — Raspberry Pi 5.

Chay WebRTC Video Server (P2P zero-latency) va fallback HTTP MJPEG stream.
Ho tro ca Picamera2 (Camera Module CSI) va OpenCV (USB webcam).

Usage tren Pi 5:
    python3 camera_stream.py
    python3 camera_stream.py --port 8554 --fps 15 --width 640 --height 480
"""
import io
import importlib
import json
import os
import sys
import time
import signal
import logging
import argparse
import fractions
import threading
from pathlib import Path
from http.server import HTTPServer, BaseHTTPRequestHandler
from typing import Any, Optional

# Auto re-exec using robot venv if aiortc is missing in current interpreter
_VENV_PYTHON = os.path.expanduser("~/HCROBOT/robot/.venv/bin/python")
if os.path.exists(_VENV_PYTHON) and sys.executable != _VENV_PYTHON:
    try:
        importlib.import_module("aiortc")
    except ImportError:
        os.execv(_VENV_PYTHON, [_VENV_PYTHON] + sys.argv)

asyncio: Any = None
av: Any = None
web: Any = None
RTCPeerConnection: Any = None
RTCSessionDescription: Any = None
RTCConfiguration: Any = None
RTCIceServer: Any = None
VideoStreamTrack: Any = object
MediaRelay: Any = None

try:
    import asyncio
    import av
    from aiohttp import web

    _aiortc = importlib.import_module("aiortc")
    _aiortc_media = importlib.import_module("aiortc.contrib.media")
    RTCPeerConnection = _aiortc.RTCPeerConnection
    RTCSessionDescription = _aiortc.RTCSessionDescription
    RTCConfiguration = _aiortc.RTCConfiguration
    RTCIceServer = _aiortc.RTCIceServer
    VideoStreamTrack = _aiortc.VideoStreamTrack
    MediaRelay = _aiortc_media.MediaRelay
    WEBRTC_AVAILABLE = True
except ImportError:
    WEBRTC_AVAILABLE = False

logger = logging.getLogger("pi5-camera")

DEFAULT_PORT = 8554
DEFAULT_FPS = 15
DEFAULT_WIDTH = 640
DEFAULT_HEIGHT = 480
DEFAULT_JPEG_QUALITY = 78
WEAK_VIDEO_WIDTH = 424
WEAK_VIDEO_FPS = 8
WEAK_JPEG_QUALITY = 50
ECO_VIDEO_FPS = 5


def stream_size(width, height, eco=False):
    if eco:
        scale = min(1, 320 / width, 240 / height)
        return tuple(max(2, round(n * scale / 2) * 2) for n in (width, height))
    if width <= WEAK_VIDEO_WIDTH:
        return width, height
    return WEAK_VIDEO_WIDTH, max(2, round(height * WEAK_VIDEO_WIDTH / width / 2) * 2)


def suppress_c_stderr():
    """Chuyen huong C-level stderr sang /dev/null de an cac thong bao loi libjpeg."""
    if sys.platform != "win32":
        try:
            devnull = os.open(os.devnull, os.O_WRONLY)
            os.dup2(devnull, 2)
            os.close(devnull)
        except Exception:
            pass


def generate_placeholder_raw(text="CAMERA DISCONNECTED / RECONNECTING..."):
    """Tao mot numpy frame BGR thong bao trang thai khi camera dang ket noi lai."""
    try:
        import numpy as np
        cv2 = importlib.import_module("cv2")

        img = np.zeros((480, 640, 3), dtype=np.uint8)
        cv2.rectangle(img, (10, 10), (630, 470), (40, 40, 40), 2)
        cv2.putText(img, "HC-ROBOT VIDEO FEED", (160, 200), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 200, 255), 2)
        cv2.putText(img, text, (100, 260), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 0, 255), 2)
        timestamp = time.strftime("%Y-%m-%d %H:%M:%S")
        cv2.putText(img, timestamp, (230, 310), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (180, 180, 180), 1)
        return img
    except Exception:
        import numpy as np
        return np.zeros((480, 640, 3), dtype=np.uint8)


def generate_placeholder_jpeg(text="CAMERA DISCONNECTED / RECONNECTING..."):
    """Tao mot JPEG frame thong bao trang thai khi camera dang ket noi lai."""
    try:
        cv2 = importlib.import_module("cv2")
        raw = generate_placeholder_raw(text)
        _, jpeg = cv2.imencode(".jpg", raw, [cv2.IMWRITE_JPEG_QUALITY, 70])
        return jpeg.tobytes()
    except Exception:
        return (
            b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x01\x00H\x00H\x00\x00\xff\xdb\x00C\x00\x08\x06\x06\x07\x06\x05\x08"
            b"\x07\x07\x07\t\t\x08\n\x0c\x14\r\x0c\x0b\x0b\x0c\x19\x12\x13\x0f\x14\x1d\x1a\x1f\x1e\x1d\x1a\x1c\x1c $.' \","
            b"#\x1c\x1c(7),01444\x1f'9=82<.342\xff\xc0\x00\x0b\x08\x00\x01\x00\x01\x01\x01\x11\x00\xff\xc4\x00\x1f\x00\x00"
            b"\x01\x05\x01\x01\x01\x01\x01\x01\x00\x00\x00\x00\x00\x00\x00\x00\x01\x02\x03\x04\x05\x06\x07\x08\t\n\x0b"
            b"\xff\xda\x00\x08\x01\x01\x00\x00?\x00\xbf\x00\xff\xd9"
        )


class CameraBackend:
    """Abstract camera backend interface."""

    def __init__(self, width, height, fps):
        self.width = width
        self.height = height
        self.fps = fps

    def start(self):
        raise NotImplementedError

    def capture_jpeg(self):
        raise NotImplementedError

    def capture_raw_frame(self):
        raise NotImplementedError

    def stop(self):
        raise NotImplementedError


class Picamera2Backend(CameraBackend):
    """Backend su dung Picamera2 cho Camera Module CSI tren Pi 5."""

    def __init__(self, width, height, fps):
        super().__init__(width, height, fps)
        self._camera: Any = None

    def start(self):
        Picamera2 = importlib.import_module("picamera2").Picamera2

        self._camera = Picamera2()
        try:
            config = self._camera.create_video_configuration(
                main={"size": (self.width, self.height), "format": "RGB888"}
            )
            self._camera.configure(config)
            self._camera.start()
            logger.info(f"Picamera2 started: {self.width}x{self.height} @ {self.fps}fps")
        except Exception:
            try:
                self._camera.close()
            except Exception:
                pass
            self._camera = None
            raise

    def capture_jpeg(self):
        buf = io.BytesIO()
        self._camera.capture_file(buf, format="jpeg")
        return buf.getvalue()

    def capture_raw_frame(self):
        cv2 = importlib.import_module("cv2")
        rgb = self._camera.capture_array()
        return cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)

    def stop(self):
        if self._camera:
            self._camera.stop()
            self._camera.close()
            self._camera = None


def _is_v4l2_capture_device(dev_path):
    """Kiem tra /dev/videoN co thuc su ho tro V4L2 Video Capture (loai bo ISP/decoder/metadata nhu video19)."""
    if sys.platform != "win32" and sys.platform.startswith("linux"):
        try:
            import errno
            import fcntl
            import struct

            # VIDIOC_QUERYCAP = _IOR('V', 0, struct v4l2_capability[104 bytes])
            VIDIOC_QUERYCAP = 0x80685600
            V4L2_CAP_VIDEO_CAPTURE = 0x00000001
            V4L2_CAP_VIDEO_M2M_MPLANE = 0x00004000
            V4L2_CAP_VIDEO_M2M = 0x00008000
            V4L2_CAP_DEVICE_CAPS = 0x80000000

            flags = os.O_RDWR | getattr(os, "O_NONBLOCK", 0)
            try:
                fd = os.open(dev_path, flags)
            except OSError as exc:
                if exc.errno == errno.EBUSY:
                    return True
                fd = os.open(dev_path, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0))

            try:
                buf = bytearray(104)
                fcntl.ioctl(fd, VIDIOC_QUERYCAP, buf)
                capabilities, device_caps = struct.unpack_from("<II", buf, 84)
                effective_caps = device_caps if (capabilities & V4L2_CAP_DEVICE_CAPS) else capabilities
                if effective_caps & (V4L2_CAP_VIDEO_M2M | V4L2_CAP_VIDEO_M2M_MPLANE):
                    return False
                return bool(effective_caps & V4L2_CAP_VIDEO_CAPTURE)
            finally:
                os.close(fd)
        except OSError as exc:
            if getattr(exc, "errno", None) in (16,):  # EBUSY
                return True
            return False
        except Exception:
            return True
    return True


def get_v4l2_video_devices():
    """Lay danh sach cac video capture device index thuc su tren Linux."""
    import glob
    import re

    indices = []
    by_id_paths = glob.glob("/dev/v4l/by-id/*index0*") or glob.glob("/dev/v4l/by-id/*")
    for bp in by_id_paths:
        try:
            target = os.path.realpath(bp)
            m = re.search(r"/dev/video(\d+)$", target)
            if m:
                idx = int(m.group(1))
                if idx not in indices and _is_v4l2_capture_device(target):
                    indices.append(idx)
        except Exception:
            pass

    dev_paths = sorted(glob.glob("/dev/video*"))
    skip_keywords = [
        "pispbe",
        "rpi-hevc",
        "hevc",
        "rpivid",
        "bcm2835-isp",
        "bcm2835-codec",
        "codec",
        "unicam-image",
        "metadata",
        "rp1-cfe",
    ]

    for p in dev_paths:
        m = re.search(r"/dev/video(\d+)$", p)
        if m:
            idx = int(m.group(1))
            if idx in indices:
                continue
            name_file = f"/sys/class/video4linux/video{idx}/name"
            if os.path.exists(name_file):
                try:
                    with open(name_file, "r") as f:
                        dev_name = f.read().strip().lower()
                    if any(kw in dev_name for kw in skip_keywords):
                        continue
                except Exception:
                    pass
            if not _is_v4l2_capture_device(p):
                continue
            indices.append(idx)

    return indices


def normalize_video_device(device):
    """Chuyen doi numeric values hoac /dev/videoN sang V4L2 index."""
    import re

    if not isinstance(device, str):
        return device

    value = device.strip()
    if value.isdigit():
        return int(value)

    match = re.fullmatch(r"/dev/video(\d+)", value)
    if match:
        return int(match.group(1))

    return value


class OpenCVBackend(CameraBackend):
    """
    Backend su dung OpenCV (USB webcam hoac V4L2).
    - Worker thread chuyen doc frame khong gay lock luong mang.
    - Hardware Watchdog tu dong khoi phuc camera sau khi dut ket noi hoac sut ap.
    - Dong thoi luu ca raw numpy frame (cho WebRTC) va JPEG bytes (cho MJPEG).
    """

    def __init__(
        self,
        width=DEFAULT_WIDTH,
        height=DEFAULT_HEIGHT,
        fps=DEFAULT_FPS,
        device=None,
        jpeg_quality=DEFAULT_JPEG_QUALITY,
    ):
        super().__init__(width, height, fps)
        self.device = device
        self.jpeg_quality = max(30, min(95, int(jpeg_quality)))
        self._cap = None
        self._cv2 = None
        self._fail_count = 0
        self._last_reconnect_time = 0.0
        self._last_good_jpeg = None
        self._last_raw_frame = None
        self._last_frame_ts = 0.0
        self._frame_seq = 0
        self._jpeg_seq = -1
        self._actual_width = width
        self._actual_height = height
        self._lock = threading.Lock()
        self._frame_cond = threading.Condition(self._lock)
        self._worker_running = False
        self._worker_thread = None
        self._reconnecting = False

    def start(self):
        with self._lock:
            cv2 = importlib.import_module("cv2")

            try:
                cv2.setLogLevel(cv2.LOG_LEVEL_ERROR)
                suppress_c_stderr()
            except Exception:
                pass

            self._cv2 = cv2
            if self.device is not None:
                candidates = [normalize_video_device(self.device)]
            else:
                system_devs = get_v4l2_video_devices()
                if sys.platform.startswith("linux"):
                    candidates = system_devs
                else:
                    candidates = system_devs if system_devs else [0, 1, 2]

            opened = False
            for dev in candidates:
                logger.info(f"Dang thu ket noi USB camera device {dev}...")
                cap = None
                try:
                    if sys.platform.startswith("linux") and hasattr(cv2, "CAP_V4L2"):
                        cap = cv2.VideoCapture(dev, cv2.CAP_V4L2)
                    else:
                        cap = cv2.VideoCapture(dev)
                except Exception:
                    cap = cv2.VideoCapture(dev)

                if cap and cap.isOpened():
                    res_candidates = [(self.width, self.height)]
                    for fallback in ((640, 480), (1280, 720)):
                        if fallback not in res_candidates:
                            res_candidates.append(fallback)

                    for try_w, try_h in res_candidates:
                        try:
                            fourcc = cv2.VideoWriter_fourcc(*"MJPG")
                            cap.set(cv2.CAP_PROP_FOURCC, fourcc)
                        except Exception:
                            pass

                        cap.set(cv2.CAP_PROP_FRAME_WIDTH, try_w)
                        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, try_h)
                        cap.set(cv2.CAP_PROP_FPS, self.fps)
                        try:
                            cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
                        except Exception:
                            pass

                        ret, frame = False, None
                        for _ in range(2):
                            ret, frame = cap.read()
                            if ret and frame is not None:
                                break

                        if ret and frame is not None:
                            self._cap = cap
                            opened = True
                            actual_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)) or frame.shape[1]
                            actual_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)) or frame.shape[0]
                            actual_fps = cap.get(cv2.CAP_PROP_FPS) or self.fps
                            self._actual_width = actual_w
                            self._actual_height = actual_h
                            self._fail_count = 0
                            self._last_raw_frame = frame
                            self._last_good_jpeg = None
                            self._jpeg_seq = -1
                            self._last_frame_ts = time.time()
                            self._frame_seq += 1
                            self._frame_cond.notify_all()
                            logger.info(
                                f"USB Camera ket noi thanh cong tai device {dev}: "
                                f"{actual_w}x{actual_h} @ {actual_fps:.0f}fps (Q={self.jpeg_quality})"
                            )
                            break

                    if opened:
                        break
                    else:
                        cap.release()

            if not opened:
                raise RuntimeError(
                    f"Khong the mo USB camera qua OpenCV (da thu {candidates})"
                )

            self._worker_running = True
            self._worker_thread = threading.Thread(target=self._frame_grabber_loop, daemon=True)
            self._worker_thread.start()

    def _frame_grabber_loop(self):
        """Worker thread lien tuc doc frame tu phan cung (khong sleep thua, lazy encode JPEG)."""
        while self._worker_running:
            cap = self._cap
            if cap is None or not cap.isOpened():
                time.sleep(0.05)
                continue

            try:
                ret, frame = cap.read()
            except Exception as e:
                logger.debug(f"Exception cap.read: {e}")
                ret = False
                frame = None

            if ret and frame is not None:
                with self._lock:
                    self._last_raw_frame = frame
                    self._last_frame_ts = time.time()
                    self._fail_count = 0
                    self._frame_seq += 1
                    self._frame_cond.notify_all()
            else:
                with self._lock:
                    self._fail_count += 1
                time.sleep(0.04)

    def wait_for_frame(self, last_seq=0, timeout=0.25):
        """Cho den khi co frame moi tu phan cung (thay cho polling sleep co dinh)."""
        with self._frame_cond:
            if self._frame_seq == last_seq and self._worker_running:
                self._frame_cond.wait(timeout=timeout)
            return self._frame_seq

    def _trigger_async_reconnect(self):
        with self._lock:
            if self._reconnecting:
                return
            now = time.time()
            if now - self._last_reconnect_time < 2.0:
                return
            self._reconnecting = True
            self._last_reconnect_time = now

        def _reconnect_task():
            logger.warning("[Camera Watchdog] Camera USB mat tin hieu/stall. Dang tu dong ket noi lai...")
            self.stop()
            time.sleep(0.3)
            try:
                self.start()
                logger.info("[Camera Watchdog] Camera USB da duoc khoi phuc thanh cong!")
            except Exception as e:
                logger.debug(f"Khoi phuc camera chua thanh cong: {e}")
            finally:
                with self._lock:
                    self._reconnecting = False

        threading.Thread(target=_reconnect_task, daemon=True).start()

    def _get_or_encode_jpeg(self):
        """Lazy-encode JPEG cho frame moi nhat va cache theo frame_seq de tranh encode lap."""
        with self._lock:
            seq = self._frame_seq
            if self._last_good_jpeg is not None and self._jpeg_seq == seq:
                return self._last_good_jpeg
            raw = self._last_raw_frame
            cv2_mod = self._cv2

        if raw is None or cv2_mod is None:
            return None

        try:
            ok, jpeg = cv2_mod.imencode(
                ".jpg", raw, [cv2_mod.IMWRITE_JPEG_QUALITY, self.jpeg_quality]
            )
            if not ok:
                return None
            jpeg_bytes = jpeg.tobytes()
            with self._lock:
                self._last_good_jpeg = jpeg_bytes
                self._jpeg_seq = seq
            return jpeg_bytes
        except Exception:
            return None

    def capture_jpeg(self):
        """Non-blocking: Lay JPEG frame moi nhat (encode theo nhu cau, cache theo frame_seq)."""
        now = time.time()
        with self._lock:
            last_ts = self._last_frame_ts
            fail_cnt = self._fail_count

        if (now - last_ts > 1.5 and last_ts > 0.0) or fail_cnt >= 15:
            self._trigger_async_reconnect()
            last_frame = self._get_or_encode_jpeg()
            if last_frame:
                return last_frame
            return generate_placeholder_jpeg("RECOVERING CAMERA SENSOR...")

        last_frame = self._get_or_encode_jpeg()
        if last_frame:
            return last_frame

        return generate_placeholder_jpeg("INITIALIZING CAMERA...")

    def capture_raw_frame(self):
        """Non-blocking: Lay raw BGR frame moi nhat cho WebRTC track."""
        now = time.time()
        with self._lock:
            last_ts = self._last_frame_ts
            last_raw = self._last_raw_frame
            fail_cnt = self._fail_count

        if (now - last_ts > 1.5 and last_ts > 0.0) or fail_cnt >= 15:
            self._trigger_async_reconnect()
            if last_raw is not None:
                return last_raw
            return generate_placeholder_raw("RECOVERING CAMERA SENSOR...")

        if last_raw is not None:
            return last_raw

        return generate_placeholder_raw("INITIALIZING CAMERA...")

    def stop(self):
        self._worker_running = False
        with self._lock:
            if self._cap:
                try:
                    self._cap.release()
                except Exception:
                    pass
                self._cap = None
            self._frame_cond.notify_all()


def has_csi_camera():
    """Kiem tra xem Pi co ket noi Camera Module CSI (Ribbon cable) hay khong."""
    import glob
    csi_nodes = glob.glob("/sys/bus/i2c/drivers/imx*") or glob.glob("/sys/bus/i2c/drivers/ov*")
    return len(csi_nodes) > 0


def create_camera_backend(width, height, fps, device=None, jpeg_quality=DEFAULT_JPEG_QUALITY):
    """Tu dong chon backend phu hop: OpenCV (USB webcam) -> Picamera2 (CSI camera)."""
    try:
        backend = OpenCVBackend(
            width, height, fps, device=device, jpeg_quality=jpeg_quality
        )
        backend.start()
        logger.info("Dang su dung OpenCV V4L2 backend cho USB Camera.")
        return backend
    except (ImportError, RuntimeError) as e:
        logger.debug(f"OpenCV USB backend khong kha dung ({e})")

    # Chi thu Picamera2 neu thuc su co CSI sensor de tranh libcamera lock /dev/video0 cua USB camera
    if has_csi_camera():
        try:
            backend = Picamera2Backend(width, height, fps)
            backend.start()
            logger.info("Dang su dung Picamera2 backend cho CSI Camera Module.")
            return backend
        except Exception as e:
            logger.debug(f"Picamera2 cung khong kha dung: {e}")

    raise RuntimeError("Khong tim thay camera backend nao kha dung")


camera_backend: Optional[CameraBackend] = None
camera_broadcaster: Optional["CameraBroadcaster"] = None


def camera_frame_age():
    age = camera_broadcaster.frame_age() if camera_broadcaster else None
    return None if age is None else round(age, 2)


class CameraBroadcaster:
    """Thread doc camera duy nhat va broadcast frame theo su kien cho ca WebRTC va MJPEG client."""

    def __init__(
        self,
        width=DEFAULT_WIDTH,
        height=DEFAULT_HEIGHT,
        fps=DEFAULT_FPS,
        device=None,
        jpeg_quality=DEFAULT_JPEG_QUALITY,
    ):
        self.width = width
        self.height = height
        self.fps = fps
        self.device = device
        self.jpeg_quality = max(30, min(95, int(jpeg_quality)))
        self.backend = None
        self._current_frame = None
        self._current_raw_frame = None
        self._frame_seq = 0
        self._live_at = None
        self._lock = threading.Lock()
        self._cond = threading.Condition(self._lock)
        self._running = False
        self._thread = None
        self._link_client = None
        self.eco = None
        self._wifi_limited = None
        self._small_jpeg = (None, None)
        self._encode_lock = threading.Lock()

    @property
    def eco_active(self):
        # Integrated main.py keeps adapting even with no MQTT broker.
        return self.eco.active if self.eco is not None else getattr(self._link_client, "eco_active", False)

    @property
    def video_limited(self):
        return bool(self.eco_active or (self._link_client is not None and self._link_client.video_limited)
                    or (self._wifi_limited and self._wifi_limited()))

    @property
    def stream_fps(self):
        if self.eco_active:
            return min(self.fps, ECO_VIDEO_FPS)
        return min(self.fps, WEAK_VIDEO_FPS) if self.video_limited else self.fps

    @property
    def stream_quality(self):
        return min(self.jpeg_quality, WEAK_JPEG_QUALITY) if self.video_limited else self.jpeg_quality

    def stream_delay(self, remote, last_sent_at):
        if remote and self.video_limited:
            return max(0., last_sent_at + 1. / max(1, self.stream_fps) - time.monotonic())
        return 0.

    def start(self):
        try:
            root = str(Path(__file__).resolve().parents[1])
            if root not in sys.path:
                sys.path.insert(0, root)
            from scripts.pi_network_status import BandwidthLimit
            self._wifi_limited = BandwidthLimit()
            from pi_mqtt import PiServiceClient
            self._link_client = PiServiceClient("camera")
            self._link_client.start()
        except Exception as exc:
            logger.warning("Camera MQTT adaptation unavailable: %s", exc)
        try:
            self.backend = create_camera_backend(
                self.width,
                self.height,
                self.fps,
                device=self.device,
                jpeg_quality=self.jpeg_quality,
            )
        except Exception as e:
            logger.warning("Camera backend chua san sang luc khoi dong (%s), se thu lai...", e)
            self.backend = None

        self._running = True
        self._thread = threading.Thread(target=self._capture_loop, daemon=True)
        self._thread.start()

    def _capture_loop(self):
        logger.info("Background Frame Broadcaster da khoi chay.")
        target_interval = 1.0 / max(1, self.fps)
        last_reconnect_try = 0.0
        last_backend_seq = 0

        while self._running:
            loop_start = time.monotonic()
            now = time.time()
            if self.backend is None and (now - last_reconnect_try >= 2.0):
                last_reconnect_try = now
                try:
                    self.backend = create_camera_backend(
                        self.width,
                        self.height,
                        self.fps,
                        device=self.device,
                        jpeg_quality=self.jpeg_quality,
                    )
                    last_backend_seq = 0
                except Exception:
                    self.backend = None

            if self.backend and hasattr(self.backend, "wait_for_frame"):
                # Event-driven: thuc day ngay khi USB camera tra frame moi (0ms sleep thua)
                backend_seq = self.backend.wait_for_frame(last_backend_seq, timeout=0.25)
                raw_frame = None
                try:
                    raw_frame = self.backend.capture_raw_frame()
                    sensor_at = getattr(self.backend, "_last_frame_ts", None)
                    self._live_at = time.time() if not sensor_at else sensor_at
                except Exception as e:
                    logger.debug("Loi capture raw frame: %s", e)

                if backend_seq != last_backend_seq or self._current_raw_frame is None:
                    last_backend_seq = backend_seq
                    if raw_frame is None:
                        raw_frame = generate_placeholder_raw("RECONNECTING CAMERA SENSOR...")
                    with self._cond:
                        self._current_raw_frame = raw_frame
                        self._current_frame = None  # Encode JPEG theo nhu cau khi co client doc
                        self._frame_seq += 1
                        self._cond.notify_all()
                continue

            jpeg_frame = None
            raw_frame = None
            if self.backend:
                try:
                    if hasattr(self.backend, "capture_raw_frame"):
                        raw_frame = self.backend.capture_raw_frame()
                    jpeg_frame = self.backend.capture_jpeg()
                    sensor_at = getattr(self.backend, "_last_frame_ts", None)
                    self._live_at = time.time() if sensor_at is None else sensor_at
                except Exception as e:
                    logger.debug("Loi capture frame: %s", e)
                    jpeg_frame = None
                    raw_frame = None

            if jpeg_frame is None:
                jpeg_frame = generate_placeholder_jpeg("RECONNECTING CAMERA SENSOR...")
            if raw_frame is None:
                raw_frame = generate_placeholder_raw("RECONNECTING CAMERA SENSOR...")

            with self._cond:
                self._current_frame = jpeg_frame
                self._current_raw_frame = raw_frame
                self._frame_seq += 1
                self._cond.notify_all()

            elapsed = time.monotonic() - loop_start
            sleep_for = target_interval - elapsed
            if sleep_for > 0:
                time.sleep(sleep_for)

    def frame_age(self):
        """Giay ke tu frame that cuoi cung cua cam bien; frame placeholder khong tinh."""
        return None if self._live_at is None else max(0.0, time.time() - self._live_at)

    def actual_resolution(self):
        w = getattr(self.backend, "_actual_width", self.width) if self.backend else self.width
        h = getattr(self.backend, "_actual_height", self.height) if self.backend else self.height
        return int(w), int(h)

    def _resolve_jpeg(self, cached_frame):
        if cached_frame is not None:
            return cached_frame
        backend = self.backend
        if backend is not None:
            try:
                frame = backend.capture_jpeg()
                if frame:
                    return frame
            except Exception as e:
                logger.debug("Loi encode JPEG: %s", e)
        return generate_placeholder_jpeg("INITIALIZING CAMERA...")

    def get_frame(self, timeout=0.2):
        with self._cond:
            if self._frame_seq == 0:
                self._cond.wait(timeout=timeout)
            cached = self._current_frame
        return self._resolve_jpeg(cached)

    def get_frame_with_seq(self, last_seq=0, timeout=0.5, *, remote=True):
        """Cho frame moi (seq khac last_seq) roi tra ve (jpeg_bytes, seq)."""
        with self._cond:
            if self._frame_seq == last_seq and self._running:
                self._cond.wait(timeout=timeout)
            seq = self._frame_seq
            cached = self._current_frame
            raw = self._current_raw_frame
        if remote and self.video_limited and raw is not None:
            # Never hold the capture lock while resizing or encoding for a viewer.
            with self._encode_lock:
                eco = self.eco_active
                key = seq, eco
                if self._small_jpeg[0] == key:
                    return self._small_jpeg[1], seq
                try:
                    cv2 = importlib.import_module("cv2")
                    h, w = raw.shape[:2]
                    size = stream_size(w, h, eco)
                    if size != (w, h):
                        raw = cv2.resize(raw, size, interpolation=cv2.INTER_AREA)
                    ok, buf = cv2.imencode(".jpg", raw, [cv2.IMWRITE_JPEG_QUALITY, self.stream_quality])
                    if ok:
                        self._small_jpeg = (key, buf.tobytes())
                        return self._small_jpeg[1], seq
                except Exception as exc:
                    logger.debug("Camera resize failed: %s", exc)
        return self._resolve_jpeg(cached), seq

    def get_raw_frame(self, timeout=0.2):
        with self._cond:
            if self._current_raw_frame is None:
                self._cond.wait(timeout=timeout)
            return self._current_raw_frame if self._current_raw_frame is not None else generate_placeholder_raw("INITIALIZING CAMERA...")

    def stop(self):
        self._running = False
        with self._cond:
            self._cond.notify_all()
        if self._link_client is not None:
            self._link_client.close()
            self._link_client = None
        if self.backend:
            try:
                self.backend.stop()
            except Exception:
                pass
            self.backend = None


if WEBRTC_AVAILABLE:
    class RobotVideoTrack(VideoStreamTrack):
        """WebRTC Video Stream Track cung cap khung hinh truc tiep tu CameraBroadcaster."""
        kind = "video"

        def __init__(self, broadcaster):
            super().__init__()
            self.broadcaster = broadcaster
            self._start = None
            self._timestamp = 0

        async def next_timestamp(self):
            if self.readyState != "live":
                aiortc_mediastreams = importlib.import_module("aiortc.mediastreams")
                raise aiortc_mediastreams.MediaStreamError

            clock_rate = 90000
            time_base = fractions.Fraction(1, clock_rate)
            frame_duration = int(clock_rate / max(1, self.broadcaster.stream_fps))

            if self._start is not None:
                elapsed = asyncio.get_running_loop().time() - self._start
                self._timestamp = max(self._timestamp + frame_duration, int(elapsed * clock_rate))
                wait = self._timestamp / clock_rate - elapsed
                if wait > 0:
                    await asyncio.sleep(wait)
            else:
                self._start = asyncio.get_event_loop().time()
                self._timestamp = 0

            return self._timestamp, time_base

        async def recv(self):
            pts, time_base = await self.next_timestamp()
            raw = self.broadcaster.get_raw_frame()
            if raw is None:
                raw = generate_placeholder_raw("CAMERA RECONNECTING...")
            frame = av.VideoFrame.from_ndarray(raw, format="bgr24")
            if self.broadcaster.video_limited:
                width, height = stream_size(frame.width, frame.height, self.broadcaster.eco_active)
                frame = frame.reformat(width=width, height=height)
            frame.pts = pts
            frame.time_base = time_base
            return frame


pcs = set()
relay = None
video_track = None


async def handle_offer(request):
    """Nhan SDP Offer tu client, khoi tao RTCPeerConnection va tra ve SDP Answer."""
    global pcs, relay, video_track, camera_broadcaster
    try:
        params = await request.json()
        offer = RTCSessionDescription(sdp=params["sdp"], type=params["type"])

        stun_env = os.environ.get("HCROBOT_WEBRTC_STUN_URLS", "").strip()
        ice_servers = (
            [RTCIceServer(urls=[u.strip() for u in stun_env.split(",") if u.strip()])]
            if stun_env
            else []
        )
        pc = RTCPeerConnection(configuration=RTCConfiguration(iceServers=ice_servers))
        pcs.add(pc)

        @pc.on("connectionstatechange")
        async def on_connectionstatechange():
            logger.info("WebRTC Peer connection state: %s", pc.connectionState)
            if pc.connectionState in ["failed", "closed", "disconnected"]:
                try:
                    await pc.close()
                except Exception:
                    pass
                pcs.discard(pc)

        if (video_track is None or getattr(video_track, "readyState", None) != "live") and camera_broadcaster:
            video_track = RobotVideoTrack(camera_broadcaster)
            relay = MediaRelay()
        elif relay is None:
            relay = MediaRelay()

        if video_track:
            pc.addTrack(relay.subscribe(video_track, buffered=False))

        await pc.setRemoteDescription(offer)
        answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)

        # Cho ICE gathering hoan tat (Vanilla ICE pattern cho WebRTC HTTP signaling)
        gather_timeout = 1.0
        start_t = time.time()
        while pc.iceGatheringState != "complete" and (time.time() - start_t) < gather_timeout:
            await asyncio.sleep(0.05)

        return web.json_response(
            {
                "sdp": pc.localDescription.sdp,
                "type": pc.localDescription.type,
            },
            headers={
                "Access-Control-Allow-Origin": "*",
                "Access-Control-Allow-Headers": "*",
                "Access-Control-Allow-Methods": "POST, OPTIONS",
            },
        )
    except Exception as e:
        logger.error("WebRTC offer error: %s", e)
        return web.json_response(
            {"error": str(e)},
            status=500,
            headers={"Access-Control-Allow-Origin": "*"},
        )


async def handle_offer_options(request):
    return web.Response(
        status=204,
        headers={
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Headers": "*",
            "Access-Control-Allow-Methods": "POST, OPTIONS",
        },
    )


async def handle_stream(request):
    """Phat MJPEG stream multipart/x-mixed-replace qua aiohttp theo frame moi (khong sleep thua)."""
    global camera_broadcaster
    resp = web.StreamResponse(
        status=200,
        reason="OK",
        headers={
            "Content-Type": "multipart/x-mixed-replace; boundary=frame",
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Pragma": "no-cache",
            "Access-Control-Allow-Origin": "*",
        },
    )
    await resp.prepare(request)
    remote = request.remote not in ("127.0.0.1", "::1")
    last_seq = 0
    last_sent_at = 0.0

    try:
        while True:
            if camera_broadcaster is None:
                frame = generate_placeholder_jpeg("INITIALIZING CAMERA...")
                seq = last_seq
                await asyncio.sleep(0.2)
            else:
                delay = camera_broadcaster.stream_delay(remote, last_sent_at)
                if delay:
                    await asyncio.sleep(delay)
                frame, seq = await asyncio.to_thread(
                    camera_broadcaster.get_frame_with_seq, last_seq, 0.5, remote=remote
                )

            now = time.monotonic()
            if seq == last_seq and (now - last_sent_at) < 1.0:
                continue

            last_seq = seq
            last_sent_at = now
            await resp.write(
                b"--frame\r\n"
                b"Content-Type: image/jpeg\r\n"
                b"Content-Length: " + str(len(frame)).encode() + b"\r\n\r\n"
                + frame + b"\r\n"
            )
    except (ConnectionResetError, asyncio.CancelledError):
        pass
    return resp


def stream_settings():
    return {
        "eco_active": bool(camera_broadcaster and camera_broadcaster.eco_active),
        "video_limited": bool(camera_broadcaster and camera_broadcaster.video_limited),
        "fps": camera_broadcaster.stream_fps if camera_broadcaster else DEFAULT_FPS,
        "jpeg_quality": camera_broadcaster.stream_quality if camera_broadcaster else DEFAULT_JPEG_QUALITY,
    }


async def handle_health(request):
    global pcs, camera_broadcaster
    dead = [p for p in pcs if p.connectionState in ["failed", "closed", "disconnected"]]
    for p in dead:
        pcs.discard(p)
    res_w, res_h = camera_broadcaster.actual_resolution() if camera_broadcaster else (DEFAULT_WIDTH, DEFAULT_HEIGHT)
    return web.json_response(
        {
            "status": "ok",
            "service": "pi5-camera-stream",
            "webrtc": WEBRTC_AVAILABLE,
            "active_webrtc_peers": len(pcs),
            "frame_age_s": camera_frame_age(),
            "resolution": f"{res_w}x{res_h}",
            **stream_settings(),
        },
        headers={"Access-Control-Allow-Origin": "*"},
    )


async def handle_snapshot(request):
    global camera_broadcaster
    frame = camera_broadcaster.get_frame(timeout=0.5) if camera_broadcaster else generate_placeholder_jpeg()
    return web.Response(
        body=frame,
        content_type="image/jpeg",
        headers={"Access-Control-Allow-Origin": "*"},
    )


async def handle_index(request):
    html = """<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>HCRobot Pi 5 WebRTC / MJPEG Stream</title>
  <style>
    body { margin: 0; background: #0c0a09; color: #f5f5f4; font-family: sans-serif; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; }
    video, img { max-width: 95vw; max-height: 80vh; border-radius: 8px; box-shadow: 0 4px 20px rgba(0,0,0,0.5); }
    .controls { margin-top: 12px; display: flex; gap: 12px; }
    button { padding: 8px 16px; background: #292524; color: #fff; border: 1px solid #44403c; border-radius: 6px; cursor: pointer; }
    button:hover { background: #44403c; }
  </style>
</head>
<body>
  <video id="v" autoplay playsinline muted></video>
  <div class="controls">
    <button onclick="startWebRTC()">WebRTC (P2P)</button>
    <button onclick="startMJPEG()">MJPEG (HTTP)</button>
  </div>
  <script>
    async function startWebRTC() {
      const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
      pc.ontrack = e => { document.getElementById('v').srcObject = e.streams[0]; };
      pc.addTransceiver('video', { direction: 'recvonly' });
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const res = await fetch('/offer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sdp: pc.localDescription.sdp, type: pc.localDescription.type }) });
      const answer = await res.json();
      await pc.setRemoteDescription(new RTCSessionDescription(answer));
    }
    function startMJPEG() {
      const v = document.getElementById('v');
      v.srcObject = null;
      v.poster = '/stream';
    }
    startWebRTC().catch(startMJPEG);
  </script>
</body>
</html>"""
    return web.Response(text=html, content_type="text/html")


async def on_shutdown(app):
    global pcs, camera_broadcaster
    for pc in set(pcs):
        await pc.close()
    pcs.clear()
    if camera_broadcaster:
        camera_broadcaster.stop()


def create_aiohttp_app():
    app = web.Application()
    app.router.add_post("/offer", handle_offer)
    app.router.add_options("/offer", handle_offer_options)
    app.router.add_get("/stream", handle_stream)
    app.router.add_get("/health", handle_health)
    app.router.add_get("/snapshot", handle_snapshot)
    app.router.add_get("/", handle_index)
    app.on_shutdown.append(on_shutdown)
    return app


class MJPEGHandler(BaseHTTPRequestHandler):
    """Fallback HTTP handler neu khong co aiohttp/aiortc."""

    def do_GET(self):
        clean_path = self.path.split("?")[0]
        if clean_path == "/stream":
            self._handle_stream()
        elif clean_path == "/health":
            self._handle_health()
        elif clean_path == "/":
            self._handle_index()
        else:
            self.send_response(404)
            self.end_headers()

    def _handle_stream(self):
        global camera_broadcaster
        self.send_response(200)
        self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
        self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
        self.send_header("Pragma", "no-cache")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()

        remote = self.client_address[0] not in ("127.0.0.1", "::1")
        last_seq = 0
        last_sent_at = 0.0
        try:
            while True:
                if camera_broadcaster is None:
                    frame = generate_placeholder_jpeg()
                    seq = last_seq
                    time.sleep(0.2)
                else:
                    delay = camera_broadcaster.stream_delay(remote, last_sent_at)
                    if delay:
                        time.sleep(delay)
                    frame, seq = camera_broadcaster.get_frame_with_seq(last_seq, timeout=0.5, remote=remote)

                now = time.monotonic()
                if seq == last_seq and (now - last_sent_at) < 1.0:
                    continue

                last_seq = seq
                last_sent_at = now
                self.wfile.write(
                    b"--frame\r\n"
                    b"Content-Type: image/jpeg\r\n"
                    + f"Content-Length: {len(frame)}\r\n\r\n".encode()
                    + frame
                    + b"\r\n"
                )
                try:
                    self.wfile.flush()
                except Exception:
                    pass
        except (BrokenPipeError, ConnectionResetError):
            logger.info("Client disconnected from stream")

    def _handle_health(self):
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(json.dumps({"status": "ok", "service": "pi5-camera-stream", "webrtc": False,
                                     "frame_age_s": camera_frame_age(), **stream_settings()}).encode())

    def _handle_index(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        html = """<!DOCTYPE html><html><body style="margin:0;background:#000"><img src="/stream" style="max-width:100%"/></body></html>"""
        self.wfile.write(html.encode())

    def log_message(self, format, *args):
        logger.debug(format, *args)


class ThreadedHTTPServer(HTTPServer):
    def server_bind(self):
        super().server_bind()
        try:
            import socket
            self.socket.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except Exception:
            pass

    def process_request(self, request, client_address):
        threading.Thread(
            target=self.process_request_thread,
            args=(request, client_address),
            daemon=True,
        ).start()

    def process_request_thread(self, request, client_address):
        try:
            self.finish_request(request, client_address)
        except Exception:
            self.handle_error(request, client_address)
        finally:
            self.shutdown_request(request)


def parse_args():
    parser = argparse.ArgumentParser(description="Pi 5 WebRTC & MJPEG Camera Stream Server")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"HTTP port (default: {DEFAULT_PORT})")
    parser.add_argument("--fps", type=int, default=DEFAULT_FPS, help=f"Frame rate (default: {DEFAULT_FPS})")
    parser.add_argument("--width", type=int, default=DEFAULT_WIDTH, help=f"Frame width (default: {DEFAULT_WIDTH})")
    parser.add_argument("--height", type=int, default=DEFAULT_HEIGHT, help=f"Frame height (default: {DEFAULT_HEIGHT})")
    parser.add_argument(
        "--jpeg-quality",
        type=int,
        default=DEFAULT_JPEG_QUALITY,
        help=f"JPEG quality 30-95 (default: {DEFAULT_JPEG_QUALITY})",
    )
    parser.add_argument("--device", default=None, help="Device index / path cho USB camera")
    return parser.parse_args()


def main():
    global camera_broadcaster, camera_backend

    args = parse_args()
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(name)s] %(levelname)s: %(message)s",
    )

    broadcaster = CameraBroadcaster(
        width=args.width,
        height=args.height,
        fps=args.fps,
        device=args.device,
        jpeg_quality=args.jpeg_quality,
    )
    broadcaster.start()
    camera_broadcaster = broadcaster
    camera_backend = broadcaster.backend

    logger.info("Pi5 Camera Stream Server started (WebRTC=%s)", WEBRTC_AVAILABLE)
    logger.info("   WebRTC Offer : http://0.0.0.0:%d/offer", args.port)
    logger.info("   MJPEG Stream : http://0.0.0.0:%d/stream", args.port)
    logger.info("   Health Check : http://0.0.0.0:%d/health", args.port)
    logger.info("   Resolution   : %dx%d @ %dfps (JPEG Q=%d)", args.width, args.height, args.fps, args.jpeg_quality)

    if WEBRTC_AVAILABLE:
        app = create_aiohttp_app()
        web.run_app(app, host="0.0.0.0", port=args.port, access_log=None)
    else:
        server = ThreadedHTTPServer(("0.0.0.0", args.port), MJPEGHandler)

        def shutdown_handler(sig, frame):
            logger.info("Shutting down camera stream server...")
            broadcaster.stop()
            server.shutdown()
            sys.exit(0)

        signal.signal(signal.SIGINT, shutdown_handler)
        signal.signal(signal.SIGTERM, shutdown_handler)
        server.serve_forever()


if __name__ == "__main__":
    main()
