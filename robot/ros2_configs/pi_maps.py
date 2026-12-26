"""Versioned map cache. A download never changes the map used by a running ROS process."""
import base64
import hashlib
import json
import math
import os
from pathlib import Path
import re
import tempfile
import zlib

import yaml


def paths(name):
    if not isinstance(name, str) or not re.fullmatch(r"[\w-]{1,128}", name):
        raise ValueError("invalid map name")
    return [prefix + name + ext for prefix in ("", "keepout/", "speed/") for ext in (".yaml", ".pgm")]


def validate(name, version, files):
    keys = paths(name)
    h = hashlib.sha256()
    for key in keys:
        h.update(hashlib.sha256(files[key]).digest())
    if h.hexdigest() != version:
        raise ValueError("wrong map version")
    grid = None
    for i in range(0, 6, 2):
        meta = yaml.safe_load(files[keys[i]])
        if not isinstance(meta, dict) or meta.get("image") != name + ".pgm":
            raise ValueError("external or missing map image")
        modes = ("raw",) if i == 4 else ("trinary", "raw")
        if meta.get("mode", "trinary") not in modes:
            raise ValueError("unsupported mask format")
        pgm = files[keys[i+1]]
        match = re.match(rb"P5\s+(?:#[^\n]*\n\s*)*(\d+)\s+(\d+)\s+255\r?\n", pgm)
        if not match:
            raise ValueError("invalid PGM header")
        w, hgt = map(int, match.groups())
        if not w or not hgt or w * hgt != len(pgm) - match.end():
            raise ValueError("incomplete PGM")
        shape = (w, hgt, meta["resolution"], meta["origin"])
        if (not meta["resolution"] > 0 or len(meta["origin"]) != 3
                or not all(math.isfinite(v) for v in [meta["resolution"], *meta["origin"]])
                or (grid and grid != shape)):
            raise ValueError("zone masks do not match map")
        grid = shape


def unpack(data, limit):
    decoder = zlib.decompressobj()
    content = decoder.decompress(base64.b64decode(data, validate=True), limit + 1)
    if not decoder.eof or decoder.unused_data or len(content) > limit:
        raise ValueError("invalid compressed map")
    return content


def atomic_json(path, data):
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as tmp:
        json.dump(data, tmp)
        tmp.flush()
        os.fsync(tmp.fileno())
    os.replace(tmp.name, path)


class MapCache:
    def __init__(self, root):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.index = self.root / "index.json"
        self.current = self.root / "active.json"
        self.versions = json.loads(self.index.read_text()) if self.index.exists() else {}

    def directory(self, name, version):
        paths(name)
        if not isinstance(version, str) or not re.fullmatch(r"[a-f0-9]{64}", version):
            raise ValueError("invalid version")
        return self.root / name / version

    def verify(self, name, version):
        folder = self.directory(name, version)
        validate(name, version, {key: (folder / key).read_bytes() for key in paths(name)})
        return folder

    def store(self, task):
        name, version = task["map_id"], task["map_version"]
        dest = self.directory(name, version)
        data = task["files"]
        if not isinstance(data, list) or len(data) != 6 or sum(map(len, data)) > 1024 * 1024:
            raise ValueError("map transfer too large")
        files = {k: unpack(v, 16384 if k.endswith(".yaml") else 8 * 1024 * 1024)
                 for k, v in zip(paths(name), data)}
        validate(name, version, files)
        dest.parent.mkdir(exist_ok=True)
        if not dest.exists():
            with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
                for key, content in files.items():
                    path = Path(tmp) / key
                    path.parent.mkdir(exist_ok=True)
                    path.write_bytes(content)
                Path(tmp).rename(dest)
        self.verify(name, version)
        versions = {**self.versions, name: version}
        atomic_json(self.index, versions)
        self.versions = versions

    def select(self, task):
        name, version = task["map_id"], task["map_version"]
        if self.versions.get(name) != version:
            raise ValueError("map not staged")
        self.verify(name, version)
        atomic_json(self.current, [name, version])

    def selected(self):
        if self.current.exists():
            name, version = json.loads(self.current.read_text())
            return name, version, self.verify(name, version)


if __name__ == "__main__":
    selected = MapCache(Path.home() / ".local/state/hcrobot/maps-v1").selected()
    if selected:
        print(*selected, sep="\n")
