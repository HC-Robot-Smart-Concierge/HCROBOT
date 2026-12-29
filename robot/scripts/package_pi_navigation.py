"""Build an offline Nav2 release with one map, both masks and no credentials."""
import argparse
import hashlib
import io
from pathlib import Path
import sys
import tarfile

ROBOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROBOT.parent / "backend" / "app" / "services" / "hardware"))
from pi_map import navigation_map  # noqa: E402


def package(name, output, *, endpoint_only=False):
    files, version = navigation_map(name)
    configs = ROBOT / "ros2_configs"
    assets = {"maps/" + k: v for k, v in files.items()}
    modules = ("lidar_ws_to_ros2", "pi_nav2", "pi_mission", "route_standby", "pi_maps", "ros2_mqtt_cmd", "check_pi_navigation",
               "localization_manager", "localization_logic", "global_localization", "localization_support",
               "lidar_odometry", "encoder_guard", "diff_drive", "nav_result_tracker", "robot_status",
               "sonar_escape", "speed_zone_logic", "vision_mqtt", "robot_geometry")
    if not endpoint_only:
        modules += ("drawn_route", "obstacle_detour", "pi_route_avoidance")
    assets["config/pi-nav.mode"] = b"endpoint\n" if endpoint_only else b"endpoint-route\n"
    for file in [*(configs / f"{module}.py" for module in modules),
                 configs / "nav2" / "navigation_launch.py", configs / "nav2" / "zone_filters_launch.py",
                 *configs.glob("nav2/*.yaml"), configs / "nav2" / "physical_navigate.xml",
                 ROBOT / "config" / "Dockerfile.pi-nav", ROBOT / "config" / "hc-pi-nav.service",
                 ROBOT / "config" / "pi-nav.acl",
                 ROBOT / "description" / "foxglove_robot.urdf",
                 configs / "start_pi_navigation.sh", ROBOT / "description" / "robot.urdf"]:
        assets[file.relative_to(ROBOT).as_posix()] = file.read_bytes().replace(b"\r\n", b"\n")
    assets["map.name"] = (name + "\n").encode()
    assets["map.version"] = (version + "\n").encode()
    assets["checksums"] = "".join(f"{hashlib.sha256(data).hexdigest()}  {path}\n"
                                  for path, data in assets.items()).encode()
    Path(output).parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(output, "w:gz") as tar:
        for path, data in assets.items():
            item = tarfile.TarInfo(path)
            item.size = len(data)
            tar.addfile(item, io.BytesIO(data))
    print(f"{output}  map={name}  version={version}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("map")
    parser.add_argument("output", type=Path)
    parser.add_argument("--endpoint-only", action="store_true",
                        help="Accept only single destinations. Omit drawn routes and disable vision requests.")
    args = parser.parse_args()
    package(args.map, args.output, endpoint_only=args.endpoint_only)
