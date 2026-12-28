"""Map-frame radio measurements stored on the Pi, independent of the admin connection."""
import asyncio
from contextlib import closing
import json
import logging
import math
from pathlib import Path
import sqlite3
import subprocess
import time

from scripts.wifi_roaming import iw, parse_link
from scripts.wifi_adapter import snapshot as adapter_status

LOG = logging.getLogger(__name__)
CELL = 0.5
MAX_AGE = 30 * 86400
MAX_ROWS = 24000
MAX_CELLS = 4096
DB = Path.home() / ".local/state/hcrobot/wifi-heatmap.sqlite3"


def valid_pose(message):
    if not isinstance(message, dict) or message.get("type") != "wifi_pose":
        return False
    name, version, pose = message.get("map"), message.get("version", ""), message.get("pose")
    return (isinstance(name, str) and 0 < len(name.strip()) <= 160
            and isinstance(version, str) and len(version) <= 128
            and isinstance(pose, list) and len(pose) == 2
            and all(type(n) in (int, float) and -10000 <= n <= 10000 for n in pose))


class WifiHeatmap:
    def __init__(self, path=DB):
        self.path = path
        self.last = None
        self.last_at = 0
        self.prune_at = 0
        self.probed_at = self.pose_at = self.measured_at = float("-inf")

    def _database(self, adapter):
        # Keep the old unlabelled observations intact. Different radios can give
        # quite different RSSI readings at the same cell on the same SSID.
        kind = adapter["kind"]
        return self.path.with_suffix(f".{kind}.sqlite3") if kind in ("usb", "onboard") else self.path

    def measure(self, robot, message, issued):
        """Called by a worker thread. The echo deadline uses the Pi clock only."""
        if not robot or not valid_pose(message) or not 0 <= time.monotonic() - issued <= 0.8:
            return
        self.pose_at = issued
        adapter = adapter_status()
        iface = adapter["interface"]
        if not iface or adapter["state"] == "switching":
            return
        raw = iw(iface, "link")
        if time.monotonic() - issued > 1:
            return
        if raw.strip() == "Not connected.":
            # The empty SSID is a separate layer. Never assign a made-up RSSI to a disconnection.
            ssid, dbm = "", None
        else:
            radio = parse_link(raw)
            if not radio:
                return
            ssid, _, dbm = radio
        x, y = (math.floor(value / CELL) for value in message["pose"])
        key = (robot, message["map"], message.get("version", ""), ssid, x, y)
        now = int(time.time())
        # Avoid giving a long stop disproportionate weight or wearing out the SD card.
        if (iface, key) == self.last and 0 <= now - self.last_at < 30:
            self.measured_at = issued
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self._database(adapter), timeout=0.4)) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS cells (
                robot TEXT, map_id TEXT, version TEXT, ssid TEXT, x INTEGER, y INTEGER,
                day INTEGER, total INTEGER, samples INTEGER, seen INTEGER,
                PRIMARY KEY (robot, map_id, version, ssid, x, y, day))""")
            db.execute("""INSERT INTO cells VALUES (?,?,?,?,?,?,?,?,1,?)
                ON CONFLICT DO UPDATE SET total=total+excluded.total,
                samples=samples+1, seen=excluded.seen""", (*key, now // 86400, dbm, now))
            if now >= self.prune_at:
                db.execute("DELETE FROM cells WHERE seen < ?", (now - MAX_AGE,))
                db.execute("""DELETE FROM cells WHERE rowid IN
                    (SELECT rowid FROM cells ORDER BY seen DESC LIMIT -1 OFFSET ?)""", (MAX_ROWS,))
                self.prune_at = now + 300
        self.last, self.last_at = (iface, key), now
        self.measured_at = issued

    def collector(self):
        now = time.monotonic()
        if now - self.probed_at > 8:
            return "bridge"
        if now - self.pose_at > 8:
            return "pose"
        if now - self.measured_at > 8:
            return "radio"
        return "measuring"

    def survey(self, robot, map_id, version=None, ssid=None):
        adapter = adapter_status()
        path = self._database(adapter)
        result = {"map_id": map_id, "robot_id": robot, "cell_m": CELL,
                  "interface": adapter["interface"], "adapter_kind": adapter["kind"],
                  "collector": self.collector(), "networks": [], "cells": []}
        if not robot or not adapter["interface"] or not path.is_file():
            return result
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=0.5)) as db:
            scope = (robot, map_id, int(time.time()) - MAX_AGE)
            if version is None:
                row = db.execute("""SELECT version FROM cells WHERE robot=? AND map_id=? AND seen>=?
                    ORDER BY seen DESC LIMIT 1""", scope).fetchone()
                if not row:
                    return result
                version = row[0]
            result["version"] = version
            networks = db.execute("""SELECT ssid FROM cells WHERE robot=? AND map_id=? AND seen>=?
                AND version=? GROUP BY ssid ORDER BY MAX(seen) DESC, ssid""", (*scope, version)).fetchall()
            if not networks:
                return result
            result["networks"] = [n[0] for n in networks]
            if ssid is None:
                ssid = networks[0][0]
            result["ssid"] = ssid
            rows = db.execute("""SELECT x, y, ROUND(SUM(total)*1.0/SUM(samples), 1), SUM(samples), MAX(seen)
                FROM cells WHERE robot=? AND map_id=? AND seen>=? AND version=? AND ssid=?
                GROUP BY x,y ORDER BY MAX(seen) DESC, x, y LIMIT ?""", (*scope, version, ssid, MAX_CELLS))
            result["cells"] = [{"x": (x + .5) * CELL, "y": (y + .5) * CELL, "dbm": dbm,
                                "count": count, "seen": seen} for x, y, dbm, count, seen in rows]
        return result


class PoseSampler:
    """Only accept one reply to each probe on the live ROS 2 sensor connection."""
    def __init__(self, heatmap, robot):
        self.heatmap = heatmap
        self.robot = robot
        self.issued = None
        self.next_probe = 0

    def probe(self, now):
        if now < self.next_probe:
            return None
        self.issued = now
        self.heatmap.probed_at = now
        self.next_probe = now + 2
        return {"type": "wifi_pose_request", "id": now}

    async def receive(self, websocket):
        while True:
            try:
                raw = await websocket.receive_text()
                if len(raw) > 1024 or self.issued is None:
                    continue
                message = json.loads(raw)
                if not valid_pose(message) or message.get("id") != self.issued:
                    continue
                issued, self.issued = self.issued, None
                await asyncio.to_thread(self.heatmap.measure, self.robot, message, issued)
            except (ValueError, OSError, subprocess.SubprocessError, sqlite3.Error) as exc:
                LOG.warning("Skipping Wi-Fi observation: %s", exc)
