"""Build a Pi endpoint kit, then snapshot, update or restore an existing HCROBOT installation.

Run 'build' and 'backup-laptop' on the laptop. On the Pi, use sudo python3 -I release.py ...
The tool never starts motors, enables services, edits credentials or replaces settings.yaml on install.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile
import zipfile

NETWORK_DRIVERS = ("scripts/pi_network_status.py", "scripts/wifi_watchdog.py", "scripts/wifi_adapter.py")
DRIVERS = (
    "main.py", "mqtt_bridge.py", "motion_watchdog.py", "pi_mqtt.py",
    "obstacle_safety.py", "lidar_safety.py", "ultrasonic_serial.py", "motor_controller.py",
    "scripts/lidar_service.py", "scripts/pi_battery_estimator.py", "scripts/pi_power_monitor.py", "scripts/pi_eco.py",
    *NETWORK_DRIVERS, "scripts/wifi_roaming.py", "scripts/wifi_heatmap.py", "setup_wifi_watchdog_service.sh",
    "scripts/ros_map_io.py", "scripts/zone_geometry.py", "scripts/nav_planner.py",
    "scripts/ros2_ws_frame.py", "scripts/camera_stream.py", "pi_wifi_radio.py",
)
UNITS = ("hc-robot", "hc-pi-nav", "mosquitto")
CONFIG = ("etc/hcrobot/mqtt.env", "etc/hcrobot/nav.env", "etc/mosquitto/mosquitto.conf",
          "etc/mosquitto/conf.d", "etc/mosquitto/pi-nav.acl", "etc/mosquitto/pi-nav.passwd",
          "etc/systemd/system/hc-robot.service", "etc/systemd/system/hc-robot.service.d",
          "etc/systemd/system/hc-pi-nav.service", "etc/systemd/system/hc-pi-nav.service.d")


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for part in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(part)
    return h.hexdigest()


def backup_laptop(project):
    """Save local maps and the WSL mapping scripts without copying credentials."""
    folders = ("robot/maps", "backend/static/maps", "frontend/public/maps", "robot/ros2_configs")
    files = [project / name for name in ("quet_map_mot_lan.bat", "tu_dong_quet_map.bat",
                                          "chay_navigation_map_tinh.bat", "start_all.bat")]
    require((project / "robot/maps").is_dir(), "Missing robot/maps")
    for folder in folders:
        root = project / folder
        for item in sorted(root.rglob("*")):
            if "__pycache__" in item.parts or item.name.startswith(".env"):
                continue
            require(not item.is_symlink() and item.resolve().is_relative_to(project),
                    f"Inspect linked file before backup: {item}")
            if item.is_file() and item.suffix != ".pyc":
                files.append(item)
    checks = {p.relative_to(project).as_posix(): digest(p) for p in files}
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    output = project / "output" / f"hc-mapping-{stamp}.zip"
    output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output, "x", zipfile.ZIP_DEFLATED) as archive:
        for name in checks:
            archive.write(project / name, name)
        archive.writestr("SHA256SUMS", "".join(f"{h}  {name}\n" for name, h in checks.items()))
    with zipfile.ZipFile(output) as archive:
        for name, expected in checks.items():
            actual = digest(zipfile.Path(archive, name))
            require(actual == expected == digest(project / name), f"Map or script changed: {name}")
    print(f"Verified {len(checks)} files: {output}", digest(output))
    return output


def build(name, output):
    from package_pi_navigation import package
    robot = Path(__file__).resolve().parents[1]
    with tempfile.TemporaryDirectory() as folder:
        nav = Path(folder) / "nav.tar.gz"
        package(name, nav, endpoint_only=True)
        files = {"release.py": Path(__file__).read_bytes().replace(b"\r\n", b"\n")}
        for driver in DRIVERS:
            files["hardware/" + driver] = (robot / driver).read_bytes().replace(b"\r\n", b"\n")
        with tarfile.open(nav) as archive:
            for member in archive:
                files["hc-nav/" + member.name] = archive.extractfile(member).read()
        files["SHA256SUMS"] = "".join(
            f"{hashlib.sha256(data).hexdigest()}  {key}\n" for key, data in files.items()
        ).encode()
        output.parent.mkdir(parents=True, exist_ok=True)
        with tarfile.open(output, "w:gz") as archive:
            for key, data in files.items():
                entry = tarfile.TarInfo(key)
                entry.size = len(data)
                archive.addfile(entry, io.BytesIO(data))
    print(output, digest(output))


def tree_fingerprint(path):
    if path.is_symlink():
        return ["link", os.readlink(path)]
    if not path.exists():
        return None
    st = path.stat()
    meta = [st.st_uid, st.st_gid, st.st_mode]
    if path.is_file():
        return [*meta, digest(path)]
    require(path.is_dir(), f"Unsupported type: {path}")
    return [*meta, {p.name: tree_fingerprint(p) for p in sorted(path.iterdir())}]


def unit_status(name, command):
    result = subprocess.run(["systemctl", command, name], capture_output=True, text=True)
    return result.stdout.strip() or "unknown"


def copy_item(source, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["cp", "-aT", "--", source, target], check=True)


class Installation:
    def __init__(self, root, home):
        self.root = root
        self.robot = home / "HCROBOT/robot"
        self.nav = home / "hc-nav"
        self.maps = self.robot / "maps"
        self.backups = root / "var/backups/hcrobot"
        self.paths = [self.nav, *(self.robot / d for d in DRIVERS), self.robot / "settings.yaml",
                      *(root / d for d in CONFIG)]
        for target in [*self.paths, self.maps, self.backups]:
            require(target.parent.resolve() == target.parent and not target.is_symlink(),
                    f"Inspect symlink before deployment: {target}")

    def snapshot(self):
        self.backups.mkdir(mode=0o700, parents=True, exist_ok=True)
        st = self.backups.stat()
        require(st.st_uid == os.geteuid() and not st.st_mode & 0o077, "Backup directory must be private")
        ident = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        dest = self.backups / ident
        dest.mkdir(mode=0o700)
        files = {}
        for path in [*self.paths, self.maps]:
            rel = str(path.relative_to(self.root))
            source = tree_fingerprint(path)
            if source is not None:
                copy_item(path, dest / "files" / rel)
                require(tree_fingerprint(dest / "files" / rel) == source, f"Copy mismatch: {path}")
            files[rel] = source
        state = {name: [unit_status(name, "is-enabled"), unit_status(name, "is-active")] for name in UNITS}
        (dest / "snapshot.json").write_text(json.dumps({"version": 7, "files": files, "units": state}, indent=2))
        print(f"Verified backup: {dest}", flush=True)
        return ident

    def verify(self, ident):
        require(re.fullmatch(r"\d{8}T\d{12}Z", ident), "Use the exact backup ID, not a path")
        dest = self.backups / ident
        for folder in (self.backups, dest):
            require(not folder.is_symlink() and folder.stat().st_uid == os.geteuid()
                    and not folder.stat().st_mode & 0o077, "Insecure backup directory")
        record = json.loads((dest / "snapshot.json").read_text())
        version = record.get("version", 1)
        require(version in (1, 2, 3, 4, 5, 6, 7), "Unsupported backup version")
        paths = self.paths if version == 1 else [*self.paths, self.maps]
        if version < 7:
            paths = [p for p in paths if p != self.robot / "scripts/wifi_adapter.py"]
        if version < 6:
            paths = [p for p in paths if p != self.robot / "scripts/wifi_heatmap.py"]
        if version < 5:
            paths = [p for p in paths if p not in {self.robot / "scripts/wifi_roaming.py",
                                                   self.robot / "setup_wifi_watchdog_service.sh"}]
        if version < 4:
            paths = [p for p in paths if p not in {self.robot / name for name in NETWORK_DRIVERS}]
        if version < 3:
            paths = [p for p in paths if p != self.robot / "pi_wifi_radio.py"]
        require(set(record["files"]) == {str(p.relative_to(self.root)) for p in paths},
                "Use the release tool that created this backup")
        for rel, expected in record["files"].items():
            require(tree_fingerprint(dest / "files" / rel) == expected, f"Invalid backup: {rel}")
        return dest, record

    def ensure_stopped(self, restoring=False):
        for unit in UNITS if restoring else UNITS[:2]:
            require(unit_status(unit, "is-active") in ("inactive", "failed"),
                    f"Check and stop {unit} before changing files")
        if shutil.which("docker"):
            running = subprocess.run(["docker", "ps", "--format", "{{.Names}}"], text=True,
                                     capture_output=True)
            require(running.returncode == 0 and "hc-pi-nav" not in running.stdout.splitlines(),
                    "Check Docker and stop the hc-pi-nav container first")

    def install(self, kit, uid, gid):
        self.ensure_stopped()
        require((self.robot / "settings.yaml").is_file() and (self.robot / "scripts").is_dir(),
                "Expected an existing, calibrated HCROBOT installation")
        subprocess.run(["sha256sum", "--quiet", "-c", "SHA256SUMS"], cwd=kit, check=True)
        nav = kit / "hc-nav"
        require((nav / "config/pi-nav.mode").read_text().strip() == "endpoint", "Wrong navigation mode")
        subprocess.run(["sha256sum", "--quiet", "-c", "checksums"], cwd=nav, check=True)
        for path in [*nav.rglob("*.py"), *(kit / "hardware" / d for d in DRIVERS if d.endswith(".py"))]:
            compile(path.read_bytes(), str(path), "exec")
        subprocess.run(["bash", "-n", str(kit / "hardware/setup_wifi_watchdog_service.sh")], check=True)
        require(not any(p.is_symlink() for p in kit.rglob("*")), "Symlink in release")
        ident = self.snapshot()
        self.ensure_stopped()
        # Keep the previous tree intact until the new tree has been fully copied.
        stage = self.nav.with_name("hc-nav.new-" + ident)
        copy_item(nav, stage)
        for p in [stage, *stage.rglob("*")]:
            os.chown(p, uid, gid)
        if self.nav.exists():
            self.nav.rename(self.nav.with_name("hc-nav.previous-" + ident))
        stage.rename(self.nav)
        for driver in DRIVERS:
            path = self.robot / driver
            tmp = path.with_name(path.name + ".new-" + ident)
            with tmp.open("xb") as out:
                out.write((kit / "hardware" / driver).read_bytes())
            os.chown(tmp, uid, gid)
            tmp.chmod(0o644)
            tmp.replace(path)
        print("Installed code only. Check MQTT, Nav2, the map, sensor settings and service configuration before startup.")

    def rollback(self, ident, restore_maps=False):
        dest, record = self.verify(ident)
        # The live SLAM directory can contain new scans made after this release.
        # The packaged map in ~/hc-nav still follows the restored Nav2 code.
        paths = [p for p in self.paths if str(p.relative_to(self.root)) in record["files"]]
        if restore_maps:
            require(record["files"].get(str(self.maps.relative_to(self.root))) is not None,
                    "Backup has no Pi mapping directory. Current maps left untouched.")
            paths = [*paths, self.maps]
        self.ensure_stopped(restoring=True)
        recovery = self.snapshot()
        self.ensure_stopped(restoring=True)
        for path in paths:
            rel = str(path.relative_to(self.root))
            prior = record["files"][rel]
            if tree_fingerprint(path) == prior:
                continue
            if path.exists():
                # Move aside, never delete. Do not leave renamed .conf files in conf.d.
                path.rename(path.with_name(path.name + ".replaced-" + recovery))
            if prior is not None:
                copy_item(dest / "files" / rel, path)
            require(tree_fingerprint(path) == prior, f"Restore mismatch: {path}")
        print("Restored files. Previous unit states (enabled, active):", record["units"])
        print("Review systemd enablement and Docker separately. No services started.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    builder = sub.add_parser("build")
    builder.add_argument("map")
    builder.add_argument("output", type=Path)
    sub.add_parser("backup-laptop")
    sub.add_parser("backup")
    sub.add_parser("install")
    sub.add_parser("verify").add_argument("id")
    rollback = sub.add_parser("rollback")
    rollback.add_argument("id")
    rollback.add_argument("--restore-maps", action="store_true",
                          help="Also restore ~/HCROBOT/robot/maps, moving current scans aside")
    args = parser.parse_args()
    if args.command == "build":
        return build(args.map, args.output)
    if args.command == "backup-laptop":
        return backup_laptop(Path(__file__).resolve().parents[2])
    import pwd
    require(os.geteuid() == 0, "Run via sudo on the Pi")
    os.umask(0o077)
    user = pwd.getpwnam("phuc")
    system = Installation(Path("/"), Path(user.pw_dir))
    if args.command == "backup":
        system.snapshot()
    elif args.command == "verify":
        _, record = system.verify(args.id)
        print("Backup OK. Previous unit states:", record["units"])
        print("Pi mapping directory saved:", record["files"].get(str(system.maps.relative_to(system.root))) is not None)
    elif args.command == "install":
        system.install(Path(__file__).resolve().parent, user.pw_uid, user.pw_gid)
    else:
        system.rollback(args.id, restore_maps=args.restore_maps)


if __name__ == "__main__":
    main()
