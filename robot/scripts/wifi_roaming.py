"""Local Wi-Fi sampling and guarded same-profile AP selection for the Pi watchdog."""
from collections import deque
import json
import logging
import os
from pathlib import Path
import re
import subprocess
import time

from scripts.wifi_watchdog import (is_manual_switch_active, run_nmcli, split_terse, has_internet,
                                   robot_idle, service_checks, services_ready)
from scripts.pi_network_status import gateway_sample, LINK_STATUS
from scripts.wifi_adapter import current_interface

LOG = logging.getLogger("hcrobot.wifi_roaming")
MAC = r"(?:[a-f0-9]{2}:){5}[a-f0-9]{2}"
WEAK_DBM = -76
GAIN_DB = 12
WEAK_SECONDS = 8
SCAN_INTERVAL = 30
COOLDOWN = 90


def iw(interface, *args):
    result = subprocess.run(["iw", "dev", interface, *args], capture_output=True, text=True,
                            timeout=3, check=True, env={**os.environ, "LC_ALL": "C"})
    return result.stdout


def link(interface):
    return parse_link(iw(interface, "link"))


def parse_link(raw):
    ap = re.search(r"Connected to (" + MAC + r")\b", raw, re.I)
    name = re.search(r"^\s*SSID: (.+)$", raw, re.M)
    level = re.search(r"signal:\s*(-\d+) dBm", raw)
    if ap and name and level and -120 <= int(level[1]) < 0:
        return name[1], ap[1].lower(), int(level[1])
    return None


def choose_ap(current, networks, scan):
    """Match NetworkManager's SSID and security, but compare actual dBm from iw."""
    ssid, old, dbm = current
    profiles = {}
    for row in networks.splitlines():
        fields = split_terse(row)
        if len(fields) == 3 and fields[1] == ssid and re.fullmatch(MAC, fields[0], re.I):
            profiles[fields[0].lower()] = fields[2]
    if old not in profiles or dbm > WEAK_DBM:
        return None
    best = None
    for block in re.split(r"(?m)^BSS ", scan)[1:]:
        address = block[:17].lower()
        if address == old or profiles.get(address) != profiles[old]:
            continue
        signal = re.search(r"signal:\s*(-[\d.]+) dBm", block)
        age = re.search(r"last seen:\s*(\d+) ms ago", block)
        if not signal or (age and int(age[1]) > 15000):
            continue
        power = float(signal[1])
        if dbm + GAIN_DB <= power < 0 and (not best or power > best[0]):
            best = power, address
    return best[1] if best else None


class LinkQuality:
    def __init__(self):
        self.samples = deque(maxlen=10)
        self.bad = self.good = 0
        self.limited = False
        self.had_reply = False

    def update(self, dbm, reply, latency):
        if reply is not None:
            self.samples.append(reply)
            self.had_reply |= reply
        # ICMP can be blocked by the campus gateway. Absence of a baseline is unknown.
        loss = (self.had_reply and len(self.samples) >= 5
                and self.samples.count(False) / len(self.samples) >= .10)
        if dbm is None or dbm <= WEAK_DBM or (latency is not None and latency >= 250) or loss:
            self.bad += 1
            self.good = 0
        elif dbm >= -70 and (latency is None or latency < 150):
            self.bad = 0
            self.good += 1
        else:
            self.bad = self.good = 0
        if self.bad >= 2:
            self.limited = True
        if self.good >= 3:
            self.limited = False
        return self.limited


class RoamingMonitor:
    def __init__(self, enabled, interface=None, path=LINK_STATUS):
        self.enabled = enabled
        self.pin = self.interface = interface
        self.path = path
        self.network = None
        self.quality = LinkQuality()
        self.weak_since = self.idle_since = self.last_sample = None
        self.next_scan = 0
        self.outcome = None

    def reset_link(self, network):
        self.weak_since = self.idle_since = None
        self.network = network
        self.quality = LinkQuality()
        self.outcome = None

    def publish(self, state, current):
        network = current[:2] if current else None
        if network != self.network:
            self.reset_link(network)
        data = {"ts": time.time(), "smart_roaming": self.enabled, "roaming": state,
                "interface": self.interface,
                "bssid": current[1] if current else None, "limited": self.quality.limited,
                "last_roam": self.outcome}
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data), encoding="utf-8")
        tmp.replace(self.path)

    def profile(self):
        result = run_nmcli(["-g", "GENERAL.CON-UUID", "device", "show", self.interface], timeout=4)
        uuid = result.stdout.strip()
        if result.returncode or not re.fullmatch(r"[0-9a-fA-F-]{36}", uuid):
            return None
        pin = run_nmcli(["-g", "802-11-wireless.bssid", "connection", "show", "uuid", uuid], timeout=4)
        if not pin.returncode and pin.stdout.strip() in ("", "--"):
            return uuid
        return None

    def activate(self, uuid, ap):
        try:
            result = run_nmcli(["--wait", "10", "connection", "up", "uuid", uuid,
                                "ifname", self.interface, "ap", ap], timeout=13)
            return result.returncode == 0
        except (OSError, subprocess.SubprocessError):
            return False

    def switch(self, current, uuid, ap):
        self.publish("switching", current)
        if self.interface != (self.pin or current_interface()) or is_manual_switch_active() or not robot_idle():
            return "unchanged"
        self.next_scan = time.monotonic() + COOLDOWN
        self.weak_since = self.idle_since = None
        self.activate(uuid, ap)
        try:
            for _ in range(2):
                time.sleep(2)
                after = link(self.interface)
                if is_manual_switch_active():
                    return "unverified"
                if after and (after[:2] != (current[0], ap) or self.profile() != uuid):
                    return "unchanged"
                if after and after[2] > current[2] and has_internet() and services_ready(service_checks()):
                    verified = link(self.interface)
                    if verified and verified[:2] == after[:2] and not is_manual_switch_active():
                        return "roamed"
                    return "unverified"
        except (OSError, subprocess.SubprocessError):
            return "unverified"
        if self.interface != (self.pin or current_interface()) or is_manual_switch_active() or not robot_idle():
            return "unverified"
        # Reuse the saved profile, never set a permanent BSSID or change its password.
        if self.activate(uuid, current[1]):
            restored = link(self.interface)
            if restored and restored[:2] == current[:2]:
                return "restored"
        return "unverified"

    def tick(self):
        now = time.monotonic()
        interface = self.pin or current_interface()
        if self.interface != interface:
            self.interface = interface
            self.reset_link(None)
            self.next_scan = 0
        if not self.interface:
            return self.publish("no_adapter", None)
        current = link(self.interface)
        network = current[:2] if current else None
        if network != self.network or self.last_sample is None or now - self.last_sample > 15:
            self.reset_link(network)
        self.last_sample = now
        _, reply, latency = gateway_sample(self.interface) if current else (None, None, None)
        self.quality.update(current[2] if current else None, reply, latency)
        if not self.enabled or not current or current[2] > WEAK_DBM or is_manual_switch_active():
            self.weak_since = self.idle_since = None
            return self.publish("monitoring", current)
        if self.weak_since is None:
            self.weak_since = now
        if now < self.next_scan:
            return self.publish("cooldown", current)
        if not robot_idle():
            self.idle_since = None
            return self.publish("deferred", current)
        if self.idle_since is None:
            self.idle_since = now
        if now - self.weak_since < WEAK_SECONDS or now - self.idle_since < 2:
            return self.publish("monitoring", current)
        self.next_scan = now + SCAN_INTERVAL
        uuid = self.profile()
        if not uuid:
            return self.publish("profile_locked", current)
        if not robot_idle() or is_manual_switch_active():
            return self.publish("deferred", current)
        result = run_nmcli(["-t", "-f", "BSSID,SSID,SECURITY", "device", "wifi", "list",
                            "ifname", self.interface, "--rescan", "yes"], timeout=12)
        if result.returncode:
            return self.publish("scan_failed", current)
        # NetworkManager may have already roamed during the rescan.
        fresh = link(self.interface)
        if not fresh or fresh[:2] != network or fresh[2] > WEAK_DBM:
            return self.publish("monitoring", fresh)
        target = choose_ap(fresh, result.stdout, iw(self.interface, "scan", "dump"))
        if not target:
            return self.publish("no_better_ap", fresh)
        if self.profile() != uuid or not robot_idle() or is_manual_switch_active():
            return self.publish("deferred", fresh)
        outcome = self.switch(fresh, uuid, target)
        after = link(self.interface)
        self.reset_link(after[:2] if after else None)
        self.outcome = outcome
        LOG.info("Smart roaming on %s: %s", self.interface, self.outcome)
        self.publish("cooldown", after)
