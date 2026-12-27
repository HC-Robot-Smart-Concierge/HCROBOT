"""Build the same static map and zone masks for deployment and endpoint admission."""
import hashlib
import re
from pathlib import Path


def navigation_map(name, root=None):
    if not re.fullmatch(r"[\w-]{1,128}", name):
        raise ValueError("Tên bản đồ không hợp lệ")
    folder = root or Path(__file__).resolve().parents[4] / "robot" / "maps"
    files = {}
    version = hashlib.sha256()
    for prefix in ("", "keepout/", "speed/"):
        stem = prefix + name
        image = (folder / (stem + ".pgm")).read_bytes()
        yaml = (folder / (stem + ".yaml")).read_text(encoding="utf-8-sig")
        # Windows maps may say MAP_MAIN.pgm while the actual file is map_main.pgm.
        match = re.search(r"(?m)^image:[ \t]*(.+)$", yaml)
        if not match or match[1].strip(" '\"").casefold() != (name + ".pgm").casefold():
            raise ValueError("Ảnh bản đồ không khớp với tên map")
        yaml = yaml[:match.start()] + f"image: {name}.pgm" + yaml[match.end():]
        files[stem + ".yaml"] = yaml.encode()
        files[stem + ".pgm"] = image
    for data in files.values():
        version.update(hashlib.sha256(data).digest())
    return files, version.hexdigest()
