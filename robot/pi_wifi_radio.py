"""Timed NetworkManager radio tests on the host. No shell or caller-selected program."""
import logging
import os
import shutil
from pathlib import Path
import subprocess
import threading
import time
import uuid


def run(*args):
    return subprocess.run(args, check=True, capture_output=True, text=True, timeout=4,
                          env={**os.environ, "LC_ALL": "C"}).stdout.strip()


class WifiRadio:
    def __init__(self, marker=Path("/var/lib/hcrobot/wifi-restore")):
        self.marker = marker
        self.lock = threading.Lock()
        self.nonce = uuid.uuid4().hex
        self.enabled = None
        self.until = 0
        self.error = None
        self._pausing = False
        # Inventory only. Never change a network interface during discovery.
        self.tools = {
            "nmcli": os.access("/usr/bin/nmcli", os.X_OK),
            "systemd-run": os.access("/usr/bin/systemd-run", os.X_OK),
            "tc": bool(shutil.which("tc") or os.access("/usr/sbin/tc", os.X_OK)),
        }

    @property
    def pause_active(self):
        # Cover the worker startup window as well as the armed restore timer.
        return self._pausing or self.until != 0

    def status(self):
        return dict(enabled=self.enabled, restore_at=self.until, error=self.error,
                    nonce=self.nonce, tools=self.tools)

    def refresh(self, *, restored=False):
        value = run("/usr/bin/nmcli", "radio", "wifi")
        self.enabled = {"enabled": True, "disabled": False}.get(value)
        if self.enabled and (restored or self.until <= time.time()):
            self.marker.unlink(missing_ok=True)
            self.until = 0

    def watch(self, stopped):
        # An outstanding marker after a power cycle or driver restart means restore now.
        while not stopped.is_set():
            if self.lock.acquire(False):
                try:
                    if self.marker.exists() and self.until <= time.time():
                        run("/usr/bin/nmcli", "radio", "wifi", "on")
                    self.refresh()
                except (OSError, subprocess.SubprocessError):
                    self.enabled = None
                finally:
                    self.lock.release()
            stopped.wait(4)

    def submit(self, command, ack, stopped):
        payload = command.get("payload")
        stamp = command.get("ts")
        if (not isinstance(payload, dict) or type(stamp) not in (int, float)
                or not -1 <= time.time() - stamp <= 5 or type(payload.get("seconds")) is not int
                or payload["seconds"] not in (0, 30, 60, 120)):
            return ack(False, "invalid_wifi_test")
        if not self.lock.acquire(False):
            return ack(False, "busy")
        if payload.get("nonce") != self.nonce or stopped.is_set():
            self.lock.release()
            return ack(False, "expired")
        self.nonce = uuid.uuid4().hex
        self._pausing = payload["seconds"] > 0
        try:
            threading.Thread(target=self.apply, args=(payload["seconds"], ack, stopped),
                             name="wifi-radio", daemon=True).start()
        except RuntimeError:
            self._pausing = False
            self.lock.release()
            ack(False, "wifi_timer_failed")

    def apply(self, seconds, ack, stopped):
        acknowledged = False
        try:
            self.error = None
            if not seconds:
                run("/usr/bin/nmcli", "radio", "wifi", "on")
                self.refresh(restored=True)
                return ack(self.enabled is True, "wifi_on" if self.enabled else "radio_unavailable")
            self.refresh()
            if not self.enabled or self.until > time.time():
                return ack(False, "radio_unavailable")
            self.marker.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            self.marker.touch(mode=0o600)
            # A separate system timer survives loss of MQTT and the Python process.
            run("/usr/bin/systemd-run", "--quiet", "--unit=hc-wifi-" + uuid.uuid4().hex,
                f"--on-active={seconds + 2}s", "--timer-property=AccuracySec=1s",
                "/usr/bin/nmcli", "radio", "wifi", "on")
            self.until = time.time() + seconds + 2
            ack(True, "wifi_timer_armed")
            acknowledged = True
            if not stopped.wait(2):
                run("/usr/bin/nmcli", "radio", "wifi", "off")
                self.refresh()
                if self.enabled is not False:
                    self.error = "wifi_off_failed"
        except (OSError, subprocess.SubprocessError):
            logging.exception("Wi-Fi test failed")
            self.error = "wifi_off_failed" if acknowledged else "wifi_timer_failed"
            if not acknowledged:
                ack(False, self.error)
        finally:
            self._pausing = False
            self.lock.release()


def host_radio(pi_nav):
    if not hasattr(os, "geteuid") or os.geteuid() != 0 or not Path("/usr/bin/nmcli").is_file():
        return None
    radio = WifiRadio()
    return radio if pi_nav or radio.marker.exists() else None
