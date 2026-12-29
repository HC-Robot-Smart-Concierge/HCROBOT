"""Reconcile local ROS maps against inventory reported by the configured Pi."""
import asyncio
import base64
import json
import logging
import re
import time
import zlib

from app.core.config import settings
from app.services.hardware.mqtt_bridge import mqtt_bridge
from app.services.hardware.pi_map import navigation_map
from app.services.hardware.ros2_runtime_service import ros2_runtime_service

log = logging.getLogger(__name__)


class SyncError(Exception):
    pass


def transfer_payload(name, root, version=None):
    files, current = navigation_map(name, root)
    if version and version != current:
        raise SyncError("Bản đồ đã thay đổi. Hãy cập nhật danh sách.")
    if any(len(raw) > (16384 if key.endswith(".yaml") else 8 * 1024 * 1024)
           for key, raw in files.items()):
        raise SyncError("Tệp map vượt kích thước hỗ trợ.")
    data = [base64.b64encode(zlib.compress(value)).decode("ascii") for value in files.values()]
    if sum(map(len, data)) > 1024 * 1024:
        raise SyncError("Gói map nén vượt 1 MiB.")
    return dict(map_id=name, map_version=current, files=data)


def catalog(root):
    rows = []
    for path in sorted(root.glob("*.yaml")):
        name = path.stem
        if name.startswith("pending_") or not re.fullmatch(r"[\w-]{1,128}", name):
            continue
        row = dict(name=name, version=None, error=None)
        try:
            if any((root / folder / (name + ext)).is_symlink()
                   for folder in ("", "keepout", "speed") for ext in (".yaml", ".pgm")):
                raise ValueError()
            pgm = path.with_suffix(".pgm").read_bytes()
            header = re.match(rb"P5\s+(?:#[^\n]*\n\s*)*(\d+)\s+(\d+)\s+255\r?\n", pgm)
            if not header or int(header[1]) * int(header[2]) != len(pgm) - header.end():
                row["error"] = "Ảnh PGM sai kích thước. Hãy kiểm tra bản gốc."
            else:
                _, row["version"] = navigation_map(name, root)
        except FileNotFoundError:
            if not path.with_suffix(".pgm").is_file():
                row["error"] = "Thiếu ảnh PGM"
        except (OSError, ValueError):
            row["error"] = "Không đọc được bản đồ"
        rows.append(row)
    return rows


def write_missing_masks(runtime, name, zones):
    from .ros2_map_utils import build_keepout_pixels, build_speed_pixels, write_mask_files
    grid = runtime._map_grid(name)
    for pair, build in ((runtime.keepout_mask_paths(name), build_keepout_pixels),
                        (runtime.speed_mask_paths(name), build_speed_pixels)):
        if not any(path.exists() for path in pair):
            pixels, _ = build(zones, grid)
            write_mask_files(pair, grid, pixels, "raw")
        elif not all(path.is_file() for path in pair):
            raise SyncError("Lớp vùng chưa đủ file. Hãy lưu lại vùng trên bản đồ.")


async def prepare_masks(runtime, name):
    import yaml
    from app.api.v1.endpoints.map_waypoints import _zone_out
    from app.core.database import AsyncSessionLocal
    from app.repositories import MapRepository
    from app.services.physical_map_storage import map_write_lock

    async with map_write_lock:
        meta = yaml.safe_load((runtime.maps_dir / (name + ".yaml")).read_text(encoding="utf-8-sig"))
        if meta["image"].casefold() != (name + ".pgm").casefold():
            raise SyncError("Tên file ảnh không khớp với bản đồ.")
        async with AsyncSessionLocal() as session:
            zones = [_zone_out(z).model_dump() for z in await MapRepository(session).list_zones(name)]
        await asyncio.to_thread(write_missing_masks, runtime, name, zones)


class PiSync:
    def __init__(self, runtime, bridge):
        self.runtime = runtime
        self.bridge = bridge
        self.config = runtime.runtime_dir / "pi-map-sync.json"
        self.lock = asyncio.Lock()
        self.errors = {}
        self.retry = {}
        self.sending = None
        self.pause_until = 0
        self.activating = None
        self.pair = ""
        self.target = [settings.mqtt_host, settings.MQTT_BROKER_PORT, settings.MQTT_TOPIC_PREFIX, settings.MQTT_ROBOT_ID]
        try:
            config = json.loads(self.config.read_text())
            self.auto = config["auto"] is True
            if config.get("target") == self.target and isinstance(config.get("profile"), str):
                self.pair = config["profile"]
        except FileNotFoundError:
            self.auto = True
        except (ValueError, OSError, TypeError, KeyError):
            self.auto = False

    @property
    def profile(self):
        return settings.PI_NAV_PROFILE.strip() or self.pair

    def preference(self, value, *, pair=None):
        self.config.parent.mkdir(parents=True, exist_ok=True)
        temp = self.config.with_suffix(".tmp")
        profile = self.pair if pair is None else pair
        temp.write_text(json.dumps({"auto": value, "profile": profile, "target": self.target}))
        temp.replace(self.config)
        self.auto = value
        self.pair = profile

    def status(self):
        profile = self.profile
        state = self.bridge.get_mission_status()
        online = bool(state.get("online"))
        sync = state.get("map_sync") or {}
        sensors = self.bridge.get_latest_sensors()
        radio = (sensors or {}).get("wifi_radio") or {}
        active = state.get("map_id")
        versions = sync.get("versions", {})
        activating = self.activating
        if activating:
            name, version, deadline = activating
            if (online and (active, state.get("map_version")) == (name, version)) or time.time() > deadline:
                self.activating = activating = None
        busy = bool(state.get("standby_route")) or state.get("state") in ("STARTING", "RUNNING")
        controller = sync.get("controller") if online else None
        ready = bool(online and profile and sync.get("sync_session") and sync.get("stationary") and not busy
                     and not self.activating and self.pause_until <= time.time())
        rows = catalog(self.runtime.maps_dir)
        for row in rows:
            name, version = row["name"], row["version"]
            row.update(active=bool(version and name == active and version == state.get("map_version")),
                       stored=bool(version and versions.get(name) == version),
                       sending=self.sending == name, error=row["error"] or self.errors.get(name))
        return dict(profile=profile, auto=self.auto, online=online, maps=rows, active=active,
                    telemetry_live=bool(sensors), emergency_stopped=(sensors or {}).get("emergency_stopped"),
                    mqtt_id=settings.MQTT_ROBOT_ID, controller=controller,
                    epoch=sync.get("epoch") if online else None, switching=bool(sync.get("switching")),
                    can_pair=bool(not profile and controller in ("pi", "wsl") and sync.get("epoch")
                                  and sync.get("stationary") and not busy and not sync.get("switching")),
                    version=state.get("map_version"), supported=bool(sync), ready=ready, busy=busy,
                    mission=state.get("state"), blocked=state.get("blocked"),
                    standby_route=state.get("standby_route"), progress=state.get("progress"),
                    route_points=len((state.get("target") or {}).get("points") or []),
                    activating=activating[0] if activating else None,
                    radio=radio.get("enabled"), radio_error=radio.get("error"),
                    network_tools=radio.get("tools"),
                    restore_at=max(self.pause_until, radio.get("restore_at") or 0), now=time.time())

    async def command(self, action, payload):
        result = await asyncio.to_thread(self.bridge.publish_system_command, action, payload, wait_ack_sec=8)
        ack = result.get("ack") or {}
        if not result.get("ok") or not result.get("acked"):
            raise SyncError("Chưa nhận xác nhận từ Pi. Kiểm tra mạng và quyền MQTT.")
        if not ack.get("ok"):
            raise SyncError({
                "busy": "Chờ xe dừng và thử lại.",
                "controller_changed": "Chế độ đã thay đổi. Kiểm tra lại trạng thái xe.",
                "controller_storage_failed": "Pi không lưu được chế độ. Kiểm tra bộ nhớ và quyền ghi.",
                "motor_stop_failed": "Pi chưa xác nhận dừng motor.",
                "invalid_map": "Pi từ chối map. Kiểm tra file, lớp vùng và dung lượng lưu trữ.",
                "wifi_timer_failed": "Pi không đặt được lịch khôi phục Wi-Fi.",
                "radio_unavailable": "Wi-Fi chưa sẵn sàng.",
            }.get(ack.get("detail"), "Pi từ chối yêu cầu. Hãy tải lại trạng thái."))
        return ack.get("detail")

    async def set_controller(self, target, epoch):
        async with self.lock:
            status = await asyncio.to_thread(self.status)
            if (not status["ready"] or status["switching"] or not epoch or status["epoch"] != epoch
                    or status["controller"] not in ("pi", "wsl") or target == status["controller"]):
                raise SyncError("Chờ xe dừng, kiểm tra trạng thái và phiên bản bộ điều khiển trên Pi.")
            sync = self.bridge.get_mission_status().get("map_sync") or {}
            if sync.get("epoch") != epoch:
                raise SyncError("Trạng thái Pi đã thay đổi. Hãy làm mới.")
            await self.command("set_controller", dict(controller=target, epoch=epoch,
                                                     sync_session=sync["sync_session"]))
            # Motor ACK and ROS status arrive on different topics. Wait for both.
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                state = self.bridge.get_mission_status()
                latest = state.get("map_sync") or {}
                if (state.get("online") and latest.get("controller") == target
                        and latest.get("epoch") and latest["epoch"] != epoch and not latest.get("switching")):
                    return
                await asyncio.sleep(0.15)
            raise SyncError("Chưa xác nhận được chế độ mới. Kiểm tra trạng thái Pi trước khi thử lại.")

    async def send(self, name, *, activate=False, expected=None, automatic=False):
        async with self.lock:
            status = await asyncio.to_thread(self.status)
            row = next((r for r in status["maps"] if r["name"] == name), None)
            if not row or not status["ready"]:
                raise SyncError("Kiểm tra bản đồ, kết nối Pi và trạng thái dừng của xe.")
            if row["error"] and row["error"] != self.errors.get(name):
                raise SyncError(row["error"])
            if automatic and (not self.auto or row["stored"] or row["active"]):
                return
            self.sending = name
            try:
                if not row["version"] and not activate:
                    await prepare_masks(self.runtime, name)
                task = await asyncio.to_thread(transfer_payload, name, self.runtime.maps_dir, expected)
                state = self.bridge.get_mission_status()
                sync = state.get("map_sync") or {}
                if not state.get("online") or not sync.get("stationary") or not sync.get("sync_session"):
                    raise SyncError("Pi chưa sẵn sàng.")
                task["sync_session"] = sync["sync_session"]
                if activate:
                    if not expected or sync["versions"].get(name) != expected:
                        raise SyncError("Cần đồng bộ đúng phiên bản trước khi sử dụng.")
                    task.pop("files")
                    await self.command("activate_map", task)
                    self.activating = name, expected, time.time() + 45
                else:
                    await self.command("sync_map", task)
                self.errors.pop(name, None)
                self.retry.pop(name, None)
            except Exception as exc:
                message = str(exc) if isinstance(exc, SyncError) else "Kiểm tra file và dữ liệu vùng trong CSDL."
                if not isinstance(exc, SyncError):
                    log.warning("Failed to prepare Pi map %s (%s)", name, type(exc).__name__)
                self.errors[name] = message
                self.retry[name] = time.monotonic() + 45
                raise SyncError(message) from exc
            finally:
                self.sending = None

    async def wifi(self, seconds, supervised):
        async with self.lock:
            status = await asyncio.to_thread(self.status)
            if seconds and (not supervised or not status["online"] or not status["supported"]
                            or status["controller"] != "pi" or status["switching"] or
                            not (status["ready"] or status["mission"] == "RUNNING")):
                raise SyncError("Cần xác nhận giám sát tại xe và kiểm tra kết nối Pi.")
            radio = (self.bridge.get_latest_sensors() or {}).get("wifi_radio") or {}
            if not status["profile"] or not radio.get("nonce") or (seconds and radio.get("enabled") is not True):
                raise SyncError("Chưa có dữ liệu Wi-Fi mới từ Pi.")
            await self.command("wifi_radio", dict(seconds=seconds, nonce=radio["nonce"]))
            self.pause_until = time.time() + seconds + 2 if seconds else 0

    async def cycle(self):
        if not self.profile or not self.auto or not self.bridge.get_mission_status().get("online"):
            return
        status = await asyncio.to_thread(self.status)
        if status["ready"]:
            for row in status["maps"]:
                name = row["name"]
                if (not row["stored"] and not row["active"] and time.monotonic() >= self.retry.get(name, 0)
                        and (not row["error"] or name in self.retry)):
                    await self.send(name, automatic=True)
                    return

    async def run(self):
        from app.services.hardware.pi_escort import reconcile
        from app.services.workflow_runtime import workflow_runtime
        while True:
            try:
                await reconcile(workflow_runtime, self.bridge, self.profile, self.bridge.get_mission_status())
                await sync_transferred_route(workflow_runtime, self.profile, self.bridge.get_mission_status())
            except Exception:
                log.exception("Pi escort sync failed; retrying next cycle")
            try:
                await self.cycle()
            except SyncError:
                pass
            except Exception:
                log.exception("Pi map sync cycle failed")
            await asyncio.sleep(4)


async def sync_transferred_route(runtime, profile, state):
    """Correlate the local Pi result after the WSL worker has released its reservation."""
    from app.models.workflow_run import WorkflowRun
    progress = state.get("progress") or {}
    rid = progress.get("workflow_run")
    if not (profile and state.get("online") and progress.get("transferred") and isinstance(rid, str)):
        return
    async with runtime.sessions() as db:
        run = await db.get(WorkflowRun, rid)
        if not run or run.robot_id != profile or run.active_robot_id or run.status != "FAILED":
            return
        event = run.payload.get("pi_standby") or {}
        index = progress.get("point_index")
        if (not event or event["mission_id"] != state.get("mission_id")
                or event["step_index"] != progress.get("step_offset")
                or type(index) is not int or not 0 <= index < event["count"]
                or state.get("map_id") != run.payload.get("map_id")):
            return
        result = dict(type="PI_ROUTE_PROGRESS", mission_id=event["mission_id"],
                      step_index=event["step_index"] + index, state=state["state"], at=state["updated"])
        previous = run.payload.get("pi_progress")
        if previous and previous["at"] >= result["at"]:
            return
        # A Pi segment is not the whole workflow. Never replay a stale WSL cursor.
        run.payload = {**run.payload, "pi_progress": result, "recovery_blocked": True, "checkpoint": None}
        run.current_step_index = result["step_index"]
        run.events = [*(run.events or [])[-99:], result]
        await db.commit()


pi_sync = PiSync(ros2_runtime_service, mqtt_bridge)
