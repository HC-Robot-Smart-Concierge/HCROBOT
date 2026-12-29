"""Robot teleop movement, Pi 5 camera/WebRTC signaling, and hardware API proxy routes."""

import asyncio
import json
import math
import re
import time
from urllib.parse import urljoin
from typing import Any, Literal, Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, FiniteFloat

from app.api.v1.endpoints.auth import require_admin_fast

from app.core.config import settings
from app.interceptors import RouteInterceptor, measure_performance
from app.services.hardware.mqtt_bridge import mqtt_bridge
from app.services.hardware.pi_map import navigation_map
from app.services.hardware.pi_sync import pi_sync
from app.repositories import MapRepository, WorkflowRepository, get_map_repository, get_workflow_repository
from app.schemas.workflow import WorkflowRoute
from app.services.physical_route_geometry import route_keepout_overlap, validate_route_wall_clearance
from app.services.zone_geometry import point_in_zone
from app.services.workflow_preflight import check, report, robot_checks
from .shared import TAG_OPS

router = APIRouter(route_class=RouteInterceptor)

_MOTION_MAP = {
    "forward": "w", "w": "w", "up": "w", "arrowup": "w",
    "backward": "s", "s": "s", "down": "s", "arrowdown": "s",
    "left": "a", "a": "a", "arrowleft": "a",
    "right": "d", "d": "d", "arrowright": "d",
    "forward_left": "wa", "wa": "wa", "aw": "wa", "up_left": "wa",
    "forward_right": "wd", "wd": "wd", "dw": "wd", "up_right": "wd",
    "backward_left": "sa", "sa": "sa", "as": "sa", "down_left": "sa",
    "backward_right": "sd", "sd": "sd", "ds": "sd", "down_right": "sd",
    "stop": "stop", "x": "stop", "space": "stop",
    "emergency_stop": "emergency_stop", "emergency_status": "emergency_status",
    "reset_emergency_stop": "reset_emergency_stop",
}


class PiMissionRequest(BaseModel):
    robot_id: str
    mission_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    map_id: str = Field(min_length=1, max_length=128)


class EndpointMission(PiMissionRequest):
    x: FiniteFloat
    y: FiniteFloat
    yaw: FiniteFloat


class RouteMission(PiMissionRequest):
    route_id: str = Field(min_length=1, max_length=160)
    route: WorkflowRoute
    repeat_count: int = Field(ge=1, le=100, strict=True)
    resume_from: Optional[str] = Field(default=None, pattern=r"^[a-f0-9]{32}$")


def _pi_profile(robot_id: str) -> bool:
    return bool(pi_sync.profile and robot_id == pi_sync.profile)


@router.get("/robot/mission", tags=TAG_OPS, dependencies=[Depends(require_admin_fast)])
def robot_mission(robot_id: str):
    if not _pi_profile(robot_id):
        return {"enabled": False}
    snapshot = mqtt_bridge.get_mission_status()
    snapshot.pop("session", None)
    sync = snapshot.pop("map_sync", None) or {}
    if sync.get("controller") == "wsl" and not sync.get("switching"):
        return {"enabled": False, "managed": True}
    if sync.get("switching"):
        snapshot["blocked"] = "switching"
    return {**snapshot, "enabled": True, "managed": True}


def _confirmed_command(action, payload=None):
    response = mqtt_bridge.publish_system_command(action, payload, wait_ack_sec=5)
    if response.get("reason") == "clock_sync_pending":
        raise HTTPException(503, "Đang đo chênh lệch giờ với Pi. Vui lòng thử lại sau vài giây.")
    if not response.get("ok"):
        raise HTTPException(503, "Không gửi được lệnh qua MQTT. Kiểm tra kết nối Pi.")
    if not response.get("acked"):
        raise HTTPException(504, "Chưa rõ Pi đã nhận lệnh hay chưa. Kiểm tra trạng thái trước khi gửi lại.")
    ack = response["ack"]
    if not ack.get("ok"):
        raise HTTPException(409, f"Pi từ chối lệnh ({ack.get('detail')}).")
    return {"confirmed": True, "detail": ack.get("detail")}


class EcoRequest(BaseModel):
    robot_id: str = Field(min_length=1, max_length=128)
    mode: Literal["auto", "eco", "normal"]


def _paired_hardware(robot_id):
    # Never let the dashboard's fallback to the only online robot retarget a command.
    if not robot_id or robot_id != (pi_sync.profile or "RC-001"):
        return None
    status = mqtt_bridge.get_status()
    if (status.get("robot_online") is not True or status.get("broker_connected") is not True
            or status.get("robot_id") != mqtt_bridge.robot_id):
        return None
    return mqtt_bridge.get_latest_hardware(max_age_sec=6)


def _eco_state(robot_id):
    eco = (_paired_hardware(robot_id) or {}).get("eco")
    if (not isinstance(eco, dict) or eco.get("robot_id") != mqtt_bridge.robot_id
            or eco.get("mode") not in ("auto", "eco", "normal")
            or not isinstance(eco.get("active"), bool)
            or type(eco.get("sampled_at")) not in (float, int)
            or not -2 <= time.time() - eco["sampled_at"] <= 10):
        return None
    return {**eco, "profile": robot_id}


@router.post("/robot/eco-mode", tags=TAG_OPS, dependencies=[Depends(require_admin_fast)])
def set_robot_eco_mode(request: EcoRequest):
    if _eco_state(request.robot_id) is None:
        raise HTTPException(409, "Chưa có dữ liệu tiết kiệm mới từ đúng Pi. Kiểm tra kết nối và phiên bản Pi.")
    result = _confirmed_command("set_eco_mode", {"mode": request.mode})
    if result["detail"] != f"eco_mode:{request.mode}":
        raise HTTPException(502, "Pi chưa xác nhận đúng chế độ đã chọn.")
    return {"confirmed": True, "mode": request.mode, "robot_id": request.robot_id}


class WifiAdapterRequest(BaseModel):
    robot_id: str = Field(min_length=1, max_length=128)
    mode: Literal["auto", "usb", "onboard"]


def _adapter_state(robot_id):
    wifi = (_paired_hardware(robot_id) or {}).get("wifi")
    adapter = wifi.get("adapter") if isinstance(wifi, dict) else None
    if (not isinstance(adapter, dict) or adapter.get("robot_id") != mqtt_bridge.robot_id
            or adapter.get("mode") not in ("auto", "usb", "onboard")
            or not isinstance(adapter.get("cards"), list)
            or adapter.get("interface") != wifi.get("interface")
            or type(adapter.get("sampled_at")) not in (float, int)
            or not -2 <= time.time() - adapter["sampled_at"] <= 10):
        return None
    return {**adapter, "profile": robot_id}


@router.post("/robot/wifi-adapter", tags=TAG_OPS, dependencies=[Depends(require_admin_fast)])
async def set_wifi_adapter(request: WifiAdapterRequest):
    from app.services.workflow_runtime import workflow_runtime

    adapter = _adapter_state(request.robot_id)
    if not adapter or adapter.get("controllable") is not True or adapter.get("state") == "switching":
        raise HTTPException(409, "Chưa thể đổi card. Kiểm tra MQTT và dịch vụ Wi-Fi trên Pi.")
    if request.mode != "auto" and not any(isinstance(c, dict) and c.get("kind") == request.mode
                                          for c in adapter["cards"]):
        raise HTTPException(409, "Pi chưa nhận diện được card Wi-Fi đã chọn.")
    if (mqtt_bridge.get_mission_status().get("state") in ("STARTING", "RUNNING")
            or (await workflow_runtime.current_workflows(robot_id=request.robot_id)).get("robot")):
        raise HTTPException(409, "Hãy kết thúc nhiệm vụ trước khi đổi card Wi-Fi.")
    result = await asyncio.to_thread(_confirmed_command, "set_wifi_adapter", {"mode": request.mode})
    if result["detail"] != f"wifi_adapter:{request.mode}":
        raise HTTPException(502, "Pi chưa xác nhận đúng lựa chọn card Wi-Fi.")
    return {"confirmed": True, "mode": request.mode, "robot_id": request.robot_id}


def _mission_context(task: PiMissionRequest, snapshot=None):
    if not _pi_profile(task.robot_id):
        raise HTTPException(409, "Robot chưa cấu hình tự hành trên Pi.")
    status = snapshot if snapshot is not None else mqtt_bridge.get_mission_status()
    if not status["online"] or not status.get("session"):
        raise HTTPException(503, "Chưa kết nối bộ điều khiển cục bộ trên Pi.")
    sync = status.get("map_sync") or {}
    if sync.get("controller") == "wsl" or sync.get("switching"):
        raise HTTPException(409, "Pi chưa nhận quyền tự hành. Kiểm tra tab Đồng bộ Pi 5.")
    if isinstance(task, RouteMission) and status.get("follow_path_ready") is not True:
        raise HTTPException(503, "Pi chưa báo sẵn sàng chạy tuyến. Kiểm tra phiên bản gói Nav2 và FollowPath.")
    try:
        _, version = navigation_map(task.map_id)
    except (OSError, ValueError) as exc:
        raise HTTPException(409, "Thiếu bản đồ hoặc lớp vùng cấm, giảm tốc.") from exc
    if status.get("map_id") != task.map_id or status.get("map_version") != version:
        raise HTTPException(409, "Bản đồ hoặc vùng an toàn trên Pi khác máy chủ. Cần đồng bộ lại.")
    return dict(session=status["session"], map_version=version)


def _check_mission_zones(points, zones):
    # NO_STOP is not part of Nav2's masks. Check every stop against the saved zones.
    for zone in zones:
        if route_keepout_overlap(points, zone) or (zone.type == "NO_STOP" and
                any(point_in_zone(p.x, p.y, zone) for p in points)):
            raise HTTPException(409, f"Điểm đến hoặc tuyến vi phạm vùng {zone.name}.")


async def _dispatch_mission(task: PiMissionRequest, action: str, payload: dict):
    from app.services.workflow_runtime import workflow_runtime

    if (await workflow_runtime.current_workflows(robot_id=task.robot_id)).get("robot"):
        raise HTTPException(409, "Workflow đang điều khiển xe.")
    ack = await asyncio.to_thread(_confirmed_command, action, payload)
    return {**ack, "mission_id": task.mission_id}


@router.post("/robot/mission", tags=TAG_OPS, dependencies=[Depends(require_admin_fast)])
async def send_robot_mission(task: EndpointMission, repo: MapRepository = Depends(get_map_repository)):
    # Keep the original motor session so a STOP during the DB checks cancels this request.
    context = await asyncio.to_thread(_mission_context, task)
    _check_mission_zones([task], await repo.list_zones(task.map_id))
    payload = task.model_dump(exclude={"robot_id"})
    payload.update(context)
    return await _dispatch_mission(task, "navigate_endpoint", payload)


async def _validated_route(task: RouteMission, repo, snapshot):
    from app.services.hardware.ros2_runtime_service import ros2_runtime_service

    # Pin the motor session before doing any asynchronous checks. A STOP invalidates it.
    context = await asyncio.to_thread(_mission_context, task, snapshot)
    saved = await repo.get_by_id(task.route_id)
    raw = (saved.execution_config or {}).get("route") if saved and saved.is_active else None
    if not raw or task.route.map_id != task.map_id or WorkflowRoute.model_validate(raw) != task.route:
        raise HTTPException(409, "Tuyến đã thay đổi, bị tắt hoặc thuộc bản đồ khác. Tải lại tuyến.")
    points = task.route.points
    if task.repeat_count > 1 and (points[0].x, points[0].y) != (points[-1].x, points[-1].y):
        raise HTTPException(409, "Hãy khép kín tuyến và lưu chặng quay về trước khi chạy nhiều vòng.")
    if any((a.x, a.y) == (b.x, b.y) for a, b in zip(points, points[1:])):
        raise HTTPException(409, "Hai điểm liên tiếp của tuyến trùng nhau.")
    _check_mission_zones(points, await MapRepository(repo.db).list_zones(task.map_id))
    try:
        await asyncio.to_thread(validate_route_wall_clearance, points,
                                ros2_runtime_service.maps_dir / f"{task.map_id}.yaml")
    except (OSError, ValueError) as exc:
        raise HTTPException(409, str(exc)) from exc
    payload = task.model_dump(exclude={"robot_id", "route"}, exclude_none=True)
    payload.update(context, points=[p.model_dump(include={"x", "y", "yaw"}) for p in points])
    return payload


def _route_cursor(snapshot, payload):
    if snapshot.get("state") != "INTERRUPTED" or snapshot.get("route_recovery") is not True:
        return None
    target = snapshot.get("target") or {}
    if any(target.get(k) != payload[k] for k in ("route_id", "map_id", "map_version", "points", "repeat_count")):
        return None
    progress = snapshot.get("progress") or {}
    index, lap = progress.get("point_index"), progress.get("lap")
    if (not snapshot.get("mission_id") or type(index) is not int or not 0 <= index < len(payload["points"])
            or type(lap) is not int or not 1 <= lap <= payload["repeat_count"]):
        return None
    anchor = index if progress.get("rejoining") else max(0, index - 1)
    if anchor >= len(payload["points"]) - 1:
        return None
    return dict(run_id=snapshot["mission_id"], index=anchor, round=lap - 1, total=len(payload["points"]),
                title=f"Điểm vào lại tuyến {anchor + 1}", type="ROUTE", at=snapshot.get("updated"))


async def _route_report(task, repo):
    from app.services.workflow_runtime import workflow_runtime
    snapshot = mqtt_bridge.get_mission_status()
    try:
        payload = await _validated_route(task, repo, snapshot)
    except HTTPException as exc:
        return report([check("plan", False, exc.detail)]), None
    checks = robot_checks(mqtt_bridge, task.robot_id, "pi")
    busy = (await workflow_runtime.current_workflows(robot_id=task.robot_id)).get("robot")
    sync = snapshot.get("map_sync") or {}
    stopped = (not busy and snapshot.get("state") not in ("RUNNING", "STARTING")
               and sync.get("stationary") is True and sync.get("controller") == "pi")
    blocked = snapshot.get("blocked")
    pose = snapshot.get("pose")
    located = (isinstance(pose, list) and len(pose) == 3
               and all(type(x) in (int, float) and math.isfinite(x) for x in pose))
    checks.extend([
        check("available", stopped, "Pi đã xác nhận xe trống và đứng yên" if stopped else
              "Chờ Pi xác nhận xe đã dừng, không có nhiệm vụ khác."),
        check("map", True, f"Bản đồ {task.map_id} và các lớp vùng đã đồng bộ"),
        check("plan", True, "Tuyến đã lưu, tường và vùng an toàn hợp lệ"),
        check("navigation", not blocked and located,
              "Nav2, định vị, LiDAR và encoder sẵn sàng" if not blocked and located
              else f"Kiểm tra định vị và cảm biến Pi ({blocked or 'not_localized'})."),
    ])
    cursor = _route_cursor(snapshot, payload)
    if task.resume_from and (not cursor or cursor["run_id"] != task.resume_from):
        checks.append(check("resume", False, "Mốc trên Pi đã thay đổi, kiểm tra lại tuyến và số vòng."))
    return report(checks, cursor), payload


@router.post("/robot/mission/route/preflight", tags=TAG_OPS, dependencies=[Depends(require_admin_fast)])
async def preflight_robot_route(task: RouteMission, repo: WorkflowRepository = Depends(get_workflow_repository)):
    result, _ = await _route_report(task, repo)
    return result


@router.post("/robot/mission/route", tags=TAG_OPS, dependencies=[Depends(require_admin_fast)])
async def send_robot_route(task: RouteMission, repo: WorkflowRepository = Depends(get_workflow_repository)):
    result, payload = await _route_report(task, repo)
    if not result["ready"]:
        raise HTTPException(409, next(c["message"] for c in result["checks"] if c["level"] == "block"))
    return await _dispatch_mission(task, "resume_route" if task.resume_from else "follow_route", payload)


@router.post("/robot/mission/stop", tags=TAG_OPS, dependencies=[Depends(require_admin_fast)])
def stop_robot_mission(robot_id: str):
    if not _pi_profile(robot_id):
        raise HTTPException(409, "Robot chưa cấu hình tự hành trên Pi.")
    # The hardware process can brake even if the ROS executor has stopped responding.
    return _confirmed_command("stop")


class RobotMoveCommand(BaseModel):
    command: str
    target_ip: Optional[str] = "100.93.152.7"
    port: Optional[int] = None
    speed: Optional[int] = None
    robot_id: Optional[str] = None
    estop_id: Optional[str] = None
    require_ack: bool = False


class WebRTCOfferRequest(BaseModel):
    sdp: str
    type: str = "offer"
    target_ip: Optional[str] = "100.93.152.7"
    port: Optional[int] = 8554


class GuestPerceptionSync(BaseModel):
    source: Literal["PI_CAMERA"]
    emotion: Optional[str] = None
    gender: Optional[str] = None
    age_group: Optional[str] = None
    confidence: Optional[float] = None
    is_face_detected: Optional[bool] = None


class AnalyzeDemographicsRequest(BaseModel):
    image_base64: str
    bbox: Optional[list[float]] = None


@router.post(
    "/robot/analyze-demographics",
    tags=TAG_OPS,
    summary="Phân tích giới tính và độ tuổi từ ảnh camera bằng InsightFace ONNX",
)
async def analyze_robot_demographics(payload: AnalyzeDemographicsRequest):
    """Nhận frame JPEG/PNG (kèm bbox tùy chọn) và trả về giới tính, độ tuổi ước lượng."""
    try:
        from app.services.vision.demographics_service import demographics_service

        return await asyncio.to_thread(
            demographics_service.analyze_image_base64,
            payload.image_base64,
            payload.bbox,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except FileNotFoundError as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except ImportError as exc:
        raise HTTPException(status_code=503, detail="Backend chưa cài đủ thư viện nhận diện độ tuổi và giới tính.") from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Lỗi phân tích nhân trắc học: {exc}")


@router.post(
    "/robot/guest-perception",
    tags=TAG_OPS,
    summary="Đồng bộ kết quả nhận diện khuôn mặt & biểu cảm từ Camera Pi 5 tới Robot",
)
async def sync_guest_perception(payload: GuestPerceptionSync):
    """
    Nhận kết quả AI nhận diện (biểu cảm khó chịu, giới tính, độ tuổi) từ camera Pi 5
    và phát sóng WebSocket tới màn hình điện thoại Robot để hiển thị hỗ trợ hoặc gợi ý dịch vụ.
    """
    from app.services.notification_manager import notification_manager

    event_data = {
        "type": "GUEST_PERCEPTION_UPDATE",
        "source": payload.source,
        "emotion": payload.emotion,
        "gender": payload.gender,
        "age_group": payload.age_group,
        "confidence": payload.confidence,
        "is_face_detected": payload.is_face_detected,
    }
    await notification_manager.broadcast_to_department("All", event_data)
    return {"status": "ok", "synced": event_data}


@router.post("/robot/control", tags=TAG_OPS, summary="Điều khiển di chuyển HCRobot (MQTT QoS 1)", dependencies=[Depends(require_admin_fast)])
@measure_performance(action_name="control_robot_movement", slow_threshold_ms=150.0)
async def control_robot_movement(cmd: RobotMoveCommand):
    raw_cmd = cmd.command.lower().strip()
    is_speed_only = raw_cmd.startswith("speed:") or raw_cmd.startswith("speed_")
    cmd_str = raw_cmd if is_speed_only else _MOTION_MAP.get(raw_cmd)
    if not cmd_str:
        raise HTTPException(status_code=422, detail="Lệnh di chuyển không hợp lệ.")
    if cmd.require_ack or cmd_str in ("stop", "emergency_stop", "emergency_status", "reset_emergency_stop"):
        if cmd_str == "reset_emergency_stop" and not cmd.estop_id:
            raise HTTPException(status_code=422, detail="Thiếu mã khóa E-STOP.")
        result = await asyncio.to_thread(
            mqtt_bridge.publish_confirmed_motion, cmd_str, robot_id=cmd.robot_id, estop_id=cmd.estop_id, speed=cmd.speed)
        if not result.get("ok"):
            if result.get("reason") == "clock_sync_pending":
                raise HTTPException(503, "Đang đo chênh lệch giờ với Pi. Hãy nhả phím và thử lại sau vài giây.")
            raise HTTPException(status_code=409 if result.get("acked") else 503,
                                detail=result.get("reason") or "Pi chưa xác nhận lệnh.")
        return {"status": "ok", "transport": "mqtt_qos1", "command_sent": cmd_str,
                "cmd_id": result["cmd_id"], "robot_id": result["robot_id"], "ack": result["ack"]}
    mqtt_res = mqtt_bridge.publish_motion_command(cmd_str, speed=cmd.speed, robot_id=cmd.robot_id)
    if mqtt_res.get("ok"):
        if is_speed_only:
            return {
                "status": "ok",
                "transport": "mqtt_qos1",
                "cmd_id": mqtt_res.get("cmd_id"),
                "speed_set": raw_cmd,
                "target": f"mqtt://{mqtt_bridge.broker_host}:{mqtt_bridge.broker_port}",
            }
        return {
            "status": "ok",
            "transport": "mqtt_qos1",
            "cmd_id": mqtt_res.get("cmd_id"),
            "command_sent": cmd_str,
            "speed": cmd.speed,
            "target": f"mqtt://{mqtt_bridge.broker_host}:{mqtt_bridge.broker_port}",
        }

    raise HTTPException(status_code=503, detail=mqtt_res.get("reason") or "mqtt_unavailable")


@router.get(
    "/robot/camera/stream",
    tags=TAG_OPS,
    summary="Reverse Proxy MJPEG Camera Stream từ Raspberry Pi 5 sang HTTPS",
)
async def proxy_camera_stream(
    target_ip: Optional[str] = "100.93.152.7",
    port: Optional[int] = 8554,
):
    """
    Chuyển tiếp (Reverse Proxy) luồng video MJPEG từ Raspberry Pi 5
    về client qua HTTPS (Tailscale Funnel / Cloudflare).
    """
    pi_camera_url = f"http://{target_ip}:{port}/stream"

    async def stream_generator():
        client = httpx.AsyncClient(timeout=httpx.Timeout(connect=5.0, read=None, write=5.0, pool=5.0))
        try:
            async with client.stream("GET", pi_camera_url) as response:
                if response.status_code != 200:
                    return
                async for chunk in response.aiter_raw(chunk_size=4096):
                    yield chunk
        except Exception:
            return
        finally:
            await client.aclose()

    return StreamingResponse(
        stream_generator(),
        media_type="multipart/x-mixed-replace; boundary=frame",
        headers={
            "Cache-Control": "no-cache, no-store, must-revalidate, pre-check=0, post-check=0, max-age=0",
            "Pragma": "no-cache",
            "Expires": "0",
            "Access-Control-Allow-Origin": "*",
            "X-Accel-Buffering": "no",
        },
    )


_camera_health_client: Optional[httpx.AsyncClient] = None


def _get_camera_health_client() -> httpx.AsyncClient:
    global _camera_health_client
    if _camera_health_client is None or _camera_health_client.is_closed:
        _camera_health_client = httpx.AsyncClient(
            timeout=3.0,
            trust_env=False,
            limits=httpx.Limits(max_connections=8, max_keepalive_connections=4),
        )
    return _camera_health_client


async def measure_tcp_ping_ms(host: str, port: int, timeout: float = 1.5) -> Optional[float]:
    """Đo độ trễ mạng thực tế (TCP connect RTT, ms) trực tiếp từ Backend tới Pi 5."""
    started = time.perf_counter()
    writer = None
    try:
        _, writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=timeout)
        elapsed_ms = (time.perf_counter() - started) * 1000.0
        return round(elapsed_ms, 1)
    except Exception:
        return None
    finally:
        if writer is not None:
            writer.close()
            try:
                await asyncio.wait_for(writer.wait_closed(), timeout=0.2)
            except Exception:
                pass


@router.get(
    "/robot/camera/health",
    tags=TAG_OPS,
    summary="Kiểm tra trạng thái kết nối Camera Stream Pi 5",
)
async def check_camera_health(
    target_ip: Optional[str] = "100.93.152.7",
    port: Optional[int] = 8554,
):
    """Kiểm tra service camera_stream.py trên Pi 5 kèm đo TCP Ping RTT trực tiếp."""
    host = (target_ip or "100.93.152.7").strip()
    cam_port = int(port or 8554)
    pi_health_url = f"http://{host}:{cam_port}/health"
    try:
        client = _get_camera_health_client()
        ping_ms, resp = await asyncio.gather(
            measure_tcp_ping_ms(host, cam_port),
            client.get(pi_health_url),
        )
        if resp.status_code == 200:
            return {"online": True, "ping_ms": ping_ms, "details": resp.json()}
    except Exception as e:
        return {"online": False, "ping_ms": None, "error": str(e)}
    return {"online": False, "ping_ms": None}


async def _read_camera_jpeg(client: httpx.AsyncClient, stream_url: str) -> bytes:
    response = await client.get(urljoin(stream_url, "snapshot"))
    if response.status_code != 404:
        response.raise_for_status()
        if response.headers.get("content-type", "").startswith("image/jpeg"):
            return response.content
        raise ValueError("Invalid camera snapshot")

    # The Pi's MJPEG-only server exposes /stream without /snapshot.
    buffer = bytearray()
    async with client.stream("GET", stream_url) as stream:
        stream.raise_for_status()
        async for chunk in stream.aiter_bytes():
            buffer.extend(chunk)
            start = buffer.find(b"\xff\xd8")
            end = buffer.find(b"\xff\xd9", start + 2) if start >= 0 else -1
            if end >= 0:
                return bytes(buffer[start:end + 2])
            if len(buffer) > 2 * 1024 * 1024:
                break
    raise ValueError("No JPEG frame in the camera stream")


def _default_pi5_host() -> str:
    pi_url = urljoin(settings.PI5_CAMERA_STREAM_URL, "/")
    return pi_url.split("://", 1)[-1].split("/", 1)[0].split(":", 1)[0] or "100.93.152.7"


async def _timed_get_json(client: httpx.AsyncClient, url: str) -> tuple[Optional[dict[str, Any]], Optional[float], Optional[int], Optional[str]]:
    started = time.perf_counter()
    try:
        resp = await client.get(url)
        latency_ms = round((time.perf_counter() - started) * 1000.0, 1)
        if resp.status_code == 200:
            return resp.json(), latency_ms, resp.status_code, None
        return None, latency_ms, resp.status_code, f"HTTP {resp.status_code}"
    except Exception as exc:
        latency_ms = round((time.perf_counter() - started) * 1000.0, 1)
        return None, latency_ms, None, str(exc)


_IW_HEX_ESCAPE_RE = re.compile(r"(?:\\x[0-9a-fA-F]{2})+")


def decode_wifi_ssid(raw_ssid: Optional[str]) -> Optional[str]:
    """Decode Linux `iw link` UTF-8 hex escapes (e.g. `C\\xc3\\xb4 Nga` -> `Cô Nga`)."""
    if not isinstance(raw_ssid, str) or not raw_ssid:
        return raw_ssid

    def _replace_hex(match: re.Match) -> str:
        hex_pairs = match.group(0).split("\\x")[1:]
        try:
            return bytes(int(h, 16) for h in hex_pairs).decode("utf-8")
        except (ValueError, UnicodeDecodeError):
            return match.group(0)

    return _IW_HEX_ESCAPE_RE.sub(_replace_hex, raw_ssid)


@router.get(
    "/robot/hardware-status",
    tags=TAG_OPS,
    summary="Tổng hợp tình trạng & tốc độ kết nối tất cả thiết bị phần cứng robot",
    dependencies=[Depends(require_admin_fast)],
)
async def get_robot_hardware_status(
    target_ip: Optional[str] = None,
    api_port: int = 8000,
    camera_port: int = 8554,
    robot_id: Optional[str] = None,
    eco_profile: Optional[str] = None,
    lang: str = "vi",
):
    """Kiểm tra song song Pi 5 (LiDAR, ESP32, Sonar/IMU/Encoder, Motor, Power) và Camera Stream, kèm đo RTT."""
    is_en = (lang or "").strip().lower().startswith("en")
    t = lambda vi_text, en_text: en_text if is_en else vi_text
    host = (target_ip or "").strip() or _default_pi5_host()
    hw_url = f"http://{host}:{api_port}/api/v1/system/hardware_status"
    cam_url = f"http://{host}:{camera_port}/health"

    mqtt_status = mqtt_bridge.get_status(robot_id=robot_id)
    mqtt_hw_cache = (
        mqtt_bridge.get_latest_hardware(max_age_sec=6.0, robot_id=robot_id)
        if robot_id or not target_ip or host == settings.mqtt_host
        else None
    )
    hw_transport = "mqtt" if mqtt_hw_cache is not None else "http"

    client = _get_camera_health_client()
    if mqtt_hw_cache is not None:
        hw_data = mqtt_hw_cache
        hw_latency_ms = mqtt_status.get("last_ack_rtt_ms")
        hw_code = 200
        hw_err = None
        cam_data, cam_latency_ms, cam_code, cam_err = await _timed_get_json(client, cam_url)
    else:
        (hw_data, hw_latency_ms, hw_code, hw_err), (cam_data, cam_latency_ms, cam_code, cam_err) = await asyncio.gather(
            _timed_get_json(client, hw_url),
            _timed_get_json(client, cam_url),
        )

    # Tương thích ngược nếu Pi 5 chưa cập nhật endpoint /api/v1/system/hardware_status
    legacy_mode = False
    if hw_data is None and hw_code == 404:
        legacy_mode = True
        (lidar_legacy, lidar_ms, _, lidar_err), (power_legacy, _, _, _) = await asyncio.gather(
            _timed_get_json(client, f"http://{host}:{api_port}/api/v1/map/lidar_status"),
            _timed_get_json(client, f"http://{host}:{api_port}/api/v1/system/power"),
        )
        if lidar_legacy is not None or power_legacy is not None:
            hw_latency_ms = lidar_ms or hw_latency_ms
            hw_err = None
            hw_data = {
                "wifi": None,
                "power": (power_legacy or {}).get("power"),
                "battery": (power_legacy or {}).get("battery"),
                "lidar": {
                    "status": (lidar_legacy or {}).get("status", "OFFLINE"),
                    "connected": bool((lidar_legacy or {}).get("is_connected")),
                    "data_live": bool((lidar_legacy or {}).get("data_live")),
                    "port": ((lidar_legacy or {}).get("device_info") or {}).get("port"),
                    "baudrate": 115200,
                    "scan_hz": None,
                    "scan_points": (lidar_legacy or {}).get("scan_points", 0),
                    "last_scan_age_sec": (lidar_legacy or {}).get("last_scan_age_sec"),
                    "last_error": (lidar_legacy or {}).get("last_error") or lidar_err,
                },
                "esp32": None,
                "motor": None,
            }

    pi_online = hw_data is not None
    power_info = (hw_data or {}).get("power") or {}
    battery_info = (hw_data or {}).get("battery") or {}
    voltage_v = power_info.get("ext5v_v") if power_info.get("ext5v_v") is not None else power_info.get("input_voltage_v")
    cpu_temp_c = power_info.get("cpu_temp_c")
    power_flags = power_info.get("flags") if isinstance(power_info.get("flags"), dict) else {}
    undervoltage = bool(
        power_info.get("undervoltage_now")
        or power_info.get("undervoltage_occurred")
        or power_flags.get("under_voltage_now")
        or power_flags.get("under_voltage_occurred")
        or power_info.get("hwmon_undervoltage")
        or power_info.get("status") in ("UNDERVOLTAGE", "LOW_VOLTAGE")
    )

    devices: list[dict[str, Any]] = []

    # 0. Wi-Fi Pi 5 (hiển thị ngay giữa Hardware Connectivity và Raspberry Pi 5)
    raw_wifi = (hw_data or {}).get("wifi")
    if pi_online and raw_wifi is None and legacy_mode:
        devices.append({
            "id": "wifi",
            "name": "Wi-Fi Pi 5",
            "category": "network",
            "connected": False,
            "status": "unknown",
            "ssid": None,
            "speed": None,
            "latency_ms": None,
            "endpoint": None,
            "metrics": [t("Cần cập nhật Pi 5", "Pi 5 update needed")],
            "detail": t(
                "Cần đồng bộ lidar_service.py mới lên Pi 5 để đọc tên & tốc độ Wi-Fi.",
                "Sync the latest lidar_service.py to Pi 5 to read Wi-Fi name and speed.",
            ),
        })
    else:
        wifi_dict: dict[str, Any] = raw_wifi if isinstance(raw_wifi, dict) else {}
        adapter = wifi_dict.get("adapter")
        wifi_conn = bool(pi_online and wifi_dict.get("connected"))
        wifi_weak = bool(wifi_conn and wifi_dict.get("status") == "WEAK")
        wifi_ssid = decode_wifi_ssid(wifi_dict.get("ssid")) if wifi_conn else None
        tx_mbps = wifi_dict.get("tx_mbps")
        rx_mbps = wifi_dict.get("rx_mbps")
        link_mbps = wifi_dict.get("link_speed_mbps")
        wifi_speed = None
        if wifi_conn:
            if tx_mbps is not None and rx_mbps is not None:
                wifi_speed = f"Tx {tx_mbps} / Rx {rx_mbps} Mbps"
            elif link_mbps is not None:
                wifi_speed = f"{link_mbps} Mbps"
            elif tx_mbps is not None:
                wifi_speed = f"{tx_mbps} Mbps"
        wifi_metrics: list[str] = []
        if wifi_dict.get("interface"):
            wifi_metrics.append(str(wifi_dict["interface"]))
        if wifi_conn and wifi_dict.get("band"):
            wifi_metrics.append(str(wifi_dict["band"]))
        if wifi_conn and wifi_dict.get("signal_dbm") is not None:
            wifi_metrics.append(f"{wifi_dict['signal_dbm']} dBm")
        if wifi_conn and wifi_dict.get("signal_percent") is not None:
            wifi_metrics.append(f"{wifi_dict['signal_percent']}%")
        devices.append({
            "id": "wifi",
            "name": "Wi-Fi Pi 5",
            "category": "network",
            "connected": wifi_conn,
            "status": "degraded" if wifi_weak else ("online" if wifi_conn else "offline"),
            "ssid": wifi_ssid,
            "bssid": wifi_dict.get("bssid") if wifi_conn else None,
            "speed": wifi_speed,
            "latency_ms": hw_latency_ms if wifi_conn else None,
            "endpoint": wifi_dict.get("interface"),
            "interface": wifi_dict.get("interface"),
            "adapter_kind": adapter.get("kind") if isinstance(adapter, dict) else None,
            "band": wifi_dict.get("band") if wifi_conn else None,
            "metrics": wifi_metrics,
            "detail": (
                t(f"Tín hiệu Wi-Fi yếu ({wifi_ssid or 'Wi-Fi'})", f"Weak Wi-Fi signal ({wifi_ssid or 'Wi-Fi'})")
                if wifi_weak
                else (
                    t(f"Đang kết nối mạng {wifi_ssid}", f"Connected to {wifi_ssid}")
                    if (wifi_conn and wifi_ssid)
                    else (
                        t("Wi-Fi đã kết nối", "Wi-Fi connected")
                        if wifi_conn
                        else (
                            t("Pi 5 ngoại tuyến — không đọc được trạng thái Wi-Fi", "Pi 5 offline — unable to read Wi-Fi status")
                            if not pi_online
                            else t("Pi 5 chưa kết nối Wi-Fi", "Pi 5 is not connected to Wi-Fi")
                        )
                    )
                )
            ),
        })

    # 1. Raspberry Pi 5 Controller
    pi_metrics: list[str] = []
    if pi_online:
        if hw_latency_ms is not None:
            pi_metrics.append(f"Ping {hw_latency_ms:.0f} ms")
        if voltage_v is not None:
            pi_metrics.append(f"{voltage_v:.2f}V")
        if cpu_temp_c is not None:
            pi_metrics.append(f"{cpu_temp_c:.0f}°C")
    devices.append({
        "id": "pi5",
        "name": "Raspberry Pi 5",
        "category": "controller",
        "connected": pi_online,
        "status": "degraded" if (pi_online and undervoltage) else ("online" if pi_online else "offline"),
        "speed": f"{hw_latency_ms:.0f} ms" if (pi_online and hw_latency_ms is not None) else None,
        "latency_ms": hw_latency_ms if pi_online else None,
        "endpoint": f"{host}:{api_port}",
        "metrics": pi_metrics,
        "detail": (
            t("Đang có cảnh báo sụt áp (Undervoltage)", "Undervoltage warning active")
            if (pi_online and undervoltage)
            else (
                t(f"Phản hồi ổn định ({host}:{api_port})", f"Healthy response ({host}:{api_port})")
                if pi_online
                else t(
                    f"Không kết nối được tới {host}:{api_port} ({hw_err or 'timeout'})",
                    f"Unable to reach {host}:{api_port} ({hw_err or 'timeout'})",
                )
            )
        ),
        "raw": {"power": power_info, "battery": battery_info},
    })

    # 2. RPLiDAR A1M8
    lidar = (hw_data or {}).get("lidar") or {}
    lidar_live = bool(pi_online and lidar.get("data_live"))
    lidar_conn = bool(pi_online and lidar.get("connected"))
    lidar_hz = lidar.get("scan_hz")
    lidar_pts = lidar.get("scan_points") or 0
    lidar_baud = lidar.get("baudrate") or 115200
    lidar_age = lidar.get("last_scan_age_sec")
    lidar_speed = None
    if lidar_live:
        lidar_speed = f"{lidar_hz} Hz · {lidar_pts} pts" if lidar_hz else f"{lidar_pts} pts · {lidar_baud} baud"
    elif lidar_conn:
        lidar_speed = f"{lidar_baud} baud"
    lidar_metrics = []
    if lidar.get("port"):
        lidar_metrics.append(str(lidar["port"]))
    if lidar_baud:
        lidar_metrics.append(f"{lidar_baud} baud")
    if lidar_age is not None:
        lidar_metrics.append(t(f"trễ {lidar_age}s", f"delay {lidar_age}s"))
    devices.append({
        "id": "lidar",
        "name": "RPLiDAR 360°",
        "category": "sensor",
        "connected": lidar_live,
        "status": "online" if lidar_live else ("degraded" if lidar_conn else "offline"),
        "speed": lidar_speed,
        "latency_ms": round(lidar_age * 1000.0) if isinstance(lidar_age, (int, float)) else None,
        "endpoint": lidar.get("port"),
        "metrics": lidar_metrics,
        "detail": (
            t(f"Đang quét 360° ({lidar_pts} điểm/vòng)", f"Scanning 360° ({lidar_pts} pts/rev)")
            if lidar_live
            else (
                lidar.get("last_error")
                or (
                    t("Đã mở cổng Serial nhưng chưa nhận được vòng quét", "Serial port open, waiting for scan frames")
                    if lidar_conn
                    else (t("Pi 5 ngoại tuyến", "Pi 5 offline") if not pi_online else t("Chưa kết nối LiDAR", "LiDAR not connected"))
                )
            )
        ),
    })

    # 3. Camera USB / Pi 5 Stream
    cam_online = cam_data is not None
    cam_age = (cam_data or {}).get("frame_age_s")
    cam_live = cam_online and isinstance(cam_age, (int, float)) and cam_age <= 2.5
    cam_fps = (cam_data or {}).get("fps")
    cam_res = (cam_data or {}).get("resolution")
    cam_webrtc = (cam_data or {}).get("webrtc")
    cam_speed = None
    if cam_live:
        parts = []
        if cam_fps:
            parts.append(f"{cam_fps} fps")
        if cam_latency_ms is not None:
            parts.append(f"{cam_latency_ms:.0f} ms")
        cam_speed = " · ".join(parts) if parts else "Live"
    elif cam_online and cam_latency_ms is not None:
        cam_speed = f"Ping {cam_latency_ms:.0f} ms"
    cam_metrics = []
    if cam_res:
        cam_metrics.append(str(cam_res))
    if cam_webrtc is not None:
        cam_metrics.append("WebRTC + MJPEG" if cam_webrtc else "MJPEG")
    if isinstance(cam_age, (int, float)):
        cam_metrics.append(t(f"ảnh {cam_age}s", f"frame {cam_age}s"))
    devices.append({
        "id": "camera",
        "name": "Camera Pi 5 (USB/CSI)",
        "category": "vision",
        "connected": cam_live,
        "status": "online" if cam_live else ("degraded" if cam_online else "offline"),
        "speed": cam_speed,
        "latency_ms": cam_latency_ms if cam_online else None,
        "endpoint": f"{host}:{camera_port}",
        "metrics": cam_metrics,
        "detail": (
            t(f"Đang phát hình ({cam_res or 'active'})", f"Streaming video ({cam_res or 'active'})")
            if cam_live
            else (
                t("Service camera online nhưng chưa có khung hình mới", "Camera service online, no recent frame")
                if cam_online
                else t(
                    f"Không kết nối được service camera ({host}:{camera_port}: {cam_err or 'timeout'})",
                    f"Unable to reach camera service ({host}:{camera_port}: {cam_err or 'timeout'})",
                )
            )
        ),
    })

    # 4. ESP32 Sensor Hub (Sonar, IMU, Encoder)
    esp = (hw_data or {}).get("esp32")
    if pi_online and esp is None and legacy_mode:
        devices.append({
            "id": "esp32",
            "name": "ESP32 (Sonar · IMU · Encoder)",
            "category": "sensor",
            "connected": False,
            "status": "unknown",
            "speed": None,
            "latency_ms": None,
            "endpoint": None,
            "metrics": [t("Cần cập nhật Pi 5", "Pi 5 update needed")],
            "detail": t(
                "Pi 5 đang chạy bản lidar_service cũ chưa có endpoint /system/hardware_status.",
                "Pi 5 is running an older lidar_service without /system/hardware_status.",
            ),
        })
    else:
        esp_dict: dict[str, Any] = esp if isinstance(esp, dict) else {}
        esp_live = bool(pi_online and esp_dict.get("data_live"))
        esp_conn = bool(pi_online and esp_dict.get("connected"))
        esp_hz = esp_dict.get("packet_hz")
        esp_baud = esp_dict.get("baudrate") or 115200
        esp_age = esp_dict.get("age_sec")
        raw_sonar = esp_dict.get("sonar")
        raw_imu = esp_dict.get("imu")
        raw_encoders = esp_dict.get("encoders")
        sonar: dict[str, Any] = raw_sonar if isinstance(raw_sonar, dict) else {}
        imu: dict[str, Any] = raw_imu if isinstance(raw_imu, dict) else {}
        encoders: dict[str, Any] = raw_encoders if isinstance(raw_encoders, dict) else {}

        # Ưu tiên lấy số đo sonar tươi nhất (2 Hz từ MQTT telemetry/sensors), fallback sang hardware_status
        mqtt_sensors = mqtt_bridge.get_latest_sensors(max_age_sec=3.0, robot_id=robot_id)
        mqtt_sonar_raw = mqtt_sensors.get("sonar") if isinstance(mqtt_sensors, dict) else None
        raw_distances = (
            mqtt_sonar_raw
            if isinstance(mqtt_sonar_raw, dict)
            else (sonar.get("distances_cm") if isinstance(sonar.get("distances_cm"), dict) else {})
        )
        sonar_distances: dict[str, Optional[float]] = {}
        for side in ("front", "rear", "left", "right"):
            val = raw_distances.get(side) if isinstance(raw_distances, dict) else None
            sonar_distances[side] = round(float(val), 1) if isinstance(val, (int, float)) else None
        live_sonar_count = sum(1 for v in sonar_distances.values() if v is not None)
        sonar_active_count = live_sonar_count if isinstance(mqtt_sonar_raw, dict) else int(sonar.get("active_count", live_sonar_count) or 0)
        sonar_live_flag = bool(sonar.get("live")) or (isinstance(mqtt_sonar_raw, dict) and live_sonar_count > 0)

        safety_meta = mqtt_sensors.get("safety") if isinstance(mqtt_sensors, dict) else None
        th_raw = safety_meta.get("thresholds") if isinstance(safety_meta, dict) and isinstance(safety_meta.get("thresholds"), dict) else {}
        sonar_thresholds = {
            "front": float(th_raw.get("forward", 15.0)),
            "rear": float(th_raw.get("backward", 12.0)),
            "left": float(th_raw.get("left", 15.0)),
            "right": float(th_raw.get("right", 15.0)),
        }

        esp_speed = None
        if esp_live:
            esp_speed = f"{esp_hz} Hz · {esp_baud} baud" if esp_hz else f"{esp_baud} baud"
        elif esp_conn:
            esp_speed = f"{esp_baud} baud"
        esp_metrics = []
        if esp_dict.get("port"):
            esp_metrics.append(str(esp_dict["port"]))
        if esp_age is not None:
            esp_metrics.append(t(f"trễ {esp_age}s", f"delay {esp_age}s"))
        sub_devices = [
            {
                "id": "sonar",
                "name": "Sonar",
                "ok": sonar_live_flag,
                "label": t(
                    f"{sonar_active_count}/{sonar.get('total_count', 4)} mắt",
                    f"{sonar_active_count}/{sonar.get('total_count', 4)} sensors",
                ) if (esp_live or sonar_live_flag) else "Offline",
            },
            {
                "id": "imu",
                "name": "IMU",
                "ok": bool(imu.get("live")),
                "label": "Online" if imu.get("live") else "Offline",
            },
            {
                "id": "encoders",
                "name": "Encoder",
                "ok": bool(encoders.get("live")),
                "label": t(
                    f"{encoders.get('channels', 4)} bánh",
                    f"{encoders.get('channels', 4)} wheels",
                ) if encoders.get("live") else "Offline",
            },
        ]
        devices.append({
            "id": "esp32",
            "name": "ESP32 (Sonar · IMU · Encoder)",
            "category": "sensor",
            "connected": esp_live,
            "status": "online" if esp_live else ("degraded" if esp_conn else "offline"),
            "speed": esp_speed,
            "latency_ms": round(esp_age * 1000.0) if isinstance(esp_age, (int, float)) else None,
            "endpoint": esp_dict.get("port"),
            "metrics": esp_metrics,
            "sub_devices": sub_devices,
            "sonar_distances": sonar_distances,
            "sonar_thresholds": sonar_thresholds,
            "detail": (
                t("Đang nhận dữ liệu cảm biến từ ESP32", "Receiving live sensor packets from ESP32")
                if esp_live
                else (
                    t("Đã mở cổng Serial nhưng chưa nhận được gói tin mới", "Serial port open, waiting for packets")
                    if esp_conn
                    else (t("Pi 5 ngoại tuyến", "Pi 5 offline") if not pi_online else t("Chưa kết nối cổng Serial ESP32", "ESP32 serial port disconnected"))
                )
            ),
        })

    # 5. Motor Controller L298N (GPIO)
    motor = (hw_data or {}).get("motor")
    if pi_online and motor is None and legacy_mode:
        devices.append({
            "id": "motor",
            "name": t("Động cơ L298N (GPIO)", "L298N Motor (GPIO)"),
            "category": "actuator",
            "connected": False,
            "status": "unknown",
            "speed": None,
            "latency_ms": None,
            "endpoint": None,
            "metrics": [t("Cần cập nhật Pi 5", "Pi 5 update needed")],
            "detail": t(
                "Cần đồng bộ lidar_service.py mới lên Pi 5 để đọc trạng thái GPIO L298N.",
                "Sync the latest lidar_service.py to Pi 5 to read L298N GPIO status.",
            ),
        })
    else:
        motor = motor or {}
        motor_conn = bool(pi_online and motor.get("connected"))
        motor_mock = bool(pi_online and motor.get("status") == "MOCK")
        motor_speed_pct = motor.get("speed_percent")
        motor_metrics = []
        if motor.get("backend") and motor.get("backend") != "none":
            motor_metrics.append(str(motor["backend"]))
        if motor.get("gpio_chip") is not None:
            motor_metrics.append(f"gpiochip{motor['gpio_chip']}")
        if motor.get("motion"):
            motor_metrics.append(str(motor["motion"]))
        devices.append({
            "id": "motor",
            "name": t("Động cơ L298N (GPIO)", "L298N Motor (GPIO)"),
            "category": "actuator",
            "connected": motor_conn,
            "status": "online" if motor_conn else ("degraded" if motor_mock else "offline"),
            "speed": f"PWM {motor_speed_pct}%" if (motor_conn and motor_speed_pct is not None) else None,
            "latency_ms": hw_latency_ms if motor_conn else None,
            "endpoint": f"gpiochip{motor['gpio_chip']}" if motor.get("gpio_chip") is not None else None,
            "metrics": motor_metrics,
            "detail": (
                t("GPIO thật sẵn sàng điều khiển 4 bánh", "Hardware GPIO ready for 4-wheel drive")
                if motor_conn
                else (
                    t("Đang chạy chế độ giả lập (Mock)", "Running in Mock simulation mode")
                    if motor_mock
                    else (t("Pi 5 ngoại tuyến", "Pi 5 offline") if not pi_online else t("Chưa khởi tạo MotorController", "MotorController not initialized"))
                )
            ),
        })

    online_count = sum(1 for d in devices if d["status"] == "online")
    degraded_count = sum(1 for d in devices if d["status"] == "degraded")
    total_count = len(devices)
    overall = (
        "online"
        if online_count == total_count
        else ("offline" if (online_count == 0 and degraded_count == 0) else "degraded")
    )

    return {
        "status": overall,
        "checked_at": round(time.time(), 3),
        "target_ip": host,
        "transport": hw_transport,
        "online_count": online_count,
        "degraded_count": degraded_count,
        "total_count": total_count,
        "mqtt": mqtt_status,
        "eco": _eco_state(eco_profile or robot_id),
        "wifi_adapter": _adapter_state(eco_profile or robot_id),
        "devices": devices,
    }


@router.get(
    "/robot/mqtt-status",
    tags=TAG_OPS,
    summary="Kiểm tra trạng thái cầu nối MQTT (Mosquitto) giữa Backend và Pi 5",
    dependencies=[Depends(require_admin_fast)],
)
async def get_robot_mqtt_status(robot_id: Optional[str] = None):
    return mqtt_bridge.get_status(robot_id=robot_id)


@router.get(
    "/robot/telemetry-trace",
    tags=TAG_OPS,
    summary="Xem Telemetry Trace Log & chẩn đoán luồng MQTT (Pi 5 <-> Mosquitto <-> Backend)",
    dependencies=[Depends(require_admin_fast)],
)
async def get_robot_telemetry_trace(robot_id: Optional[str] = None, lang: str = "vi"):
    return mqtt_bridge.get_diagnostics(robot_id=robot_id, lang=lang)


class RobotStuckAlertRequest(BaseModel):
    robot_id: Optional[str] = None
    reason: str = "Robot bị kẹt do vật cản, không thể tự thoát."
    source: str = "robot"
    pose: Optional[dict[str, Any]] = None
    location: Optional[str] = None
    details: Optional[dict[str, Any]] = None
    force: bool = False


@router.post(
    "/robot/stuck-alert",
    tags=TAG_OPS,
    summary="Nhận cảnh báo robot bị kẹt từ Pi 5 / ROS 2 (HTTP fallback) và gửi Notification tới Admin",
)
async def report_robot_stuck_alert(req: RobotStuckAlertRequest):
    from app.services.robot_stuck_alerts import DEFAULT_COOLDOWN_SECONDS, notify_admin_robot_stuck

    result = await notify_admin_robot_stuck(
        req.reason,
        robot_id=req.robot_id,
        source=req.source,
        pose=req.pose,
        location=req.location,
        details=req.details,
        cooldown_sec=0.0 if req.force else DEFAULT_COOLDOWN_SECONDS,
    )
    return {
        "status": "sent" if result is not None else "cooldown_skipped",
        "notification": result,
    }


@router.post(
    "/robot/telemetry-trace/clear",
    tags=TAG_OPS,
    summary="Xóa bộ đệm nhật ký Telemetry Trace MQTT",
    dependencies=[Depends(require_admin_fast)],
)
async def clear_robot_telemetry_trace(robot_id: Optional[str] = None):
    mqtt_bridge.clear_trace_events(robot_id=robot_id)
    return {"status": "ok"}


@router.get("/robot/power", tags=TAG_OPS, summary="Đọc trạng thái pin ước tính từ Pi 5 (MQTT QoS 0 + HTTP Fallback)")
async def get_robot_power_status(robot_id: Optional[str] = None):
    """Public read-only proxy for Pi 5 battery telemetry so HTTPS kiosks never hit Mixed Content."""
    mqtt_hw = mqtt_bridge.get_latest_hardware(max_age_sec=6.0, robot_id=robot_id)
    if mqtt_hw is not None and (mqtt_hw.get("power") is not None or mqtt_hw.get("battery") is not None):
        return {
            "status": "SUCCESS",
            "source": "mqtt",
            "power": mqtt_hw.get("power"),
            "battery": mqtt_hw.get("battery"),
        }

    pi_power_url = urljoin(settings.PI5_CAMERA_STREAM_URL, "/")
    host = pi_power_url.split("://", 1)[-1].split("/", 1)[0].split(":", 1)[0] or "100.93.152.7"
    target_url = f"http://{host}:8000/api/v1/system/power"
    try:
        async with httpx.AsyncClient(timeout=3.0, trust_env=False) as client:
            resp = await client.get(target_url)
            if resp.status_code == 200:
                return resp.json()
    except Exception as exc:
        return {
            "status": "offline",
            "online": False,
            "power": None,
            "battery": None,
            "detail": f"Pi 5 ngoai tuyen ({target_url}): {exc}",
        }
    return {"status": "offline", "online": False, "power": None, "battery": None}


@router.get("/robot/camera/snapshot", tags=TAG_OPS)
async def camera_snapshot():
    """Return a fresh JPEG from the configured Pi camera for kiosk face detection."""
    stream_url = settings.PI5_CAMERA_STREAM_URL
    try:
        async with asyncio.timeout(3), httpx.AsyncClient(timeout=3, trust_env=False) as client:
            health = await client.get(urljoin(stream_url, "health"))
            health.raise_for_status()
            age = health.json().get("frame_age_s")
            if not isinstance(age, (int, float)) or not 0 <= age <= 2:
                raise ValueError("Camera frame is stale")
            jpeg = await _read_camera_jpeg(client, stream_url)
    except (httpx.HTTPError, ValueError, TimeoutError) as exc:
        raise HTTPException(status_code=503, detail="Camera Pi chưa có ảnh mới.") from exc
    return Response(jpeg, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@router.post(
    "/robot/camera/webrtc-offer",
    tags=TAG_OPS,
    summary="Signaling WebRTC Offer từ trình duyệt tới Camera Streamer Pi 5",
)
async def exchange_camera_webrtc_offer(payload: WebRTCOfferRequest):
    """
    Chuyển tiếp SDP Offer từ Web Frontend tới WebRTC Server trên Pi 5 (port 8554/offer)
    và trả về SDP Answer từ Pi 5 để thiết lập kết nối WebRTC P2P siêu mượt không độ trễ.
    """
    target_host = payload.target_ip or "100.93.152.7"
    target_port = payload.port or 8554
    pi_offer_url = f"http://{target_host}:{target_port}/offer"
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(connect=3.0, read=8.0, write=5.0, pool=5.0),
            trust_env=False,
        ) as client:
            resp = await client.post(
                pi_offer_url,
                json={"sdp": payload.sdp, "type": payload.type},
                headers={"Content-Type": "application/json"},
            )
            if resp.status_code == 200:
                return resp.json()
            raise HTTPException(
                status_code=resp.status_code,
                detail=f"Camera WebRTC streamer returned HTTP {resp.status_code}: {resp.text}",
            )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Không thể kết nối tới WebRTC Streamer trên Pi 5 ({pi_offer_url}): {exc}",
        )


def _pi5_proxy_timeout(method: str, path: str) -> httpx.Timeout:
    """Return bounded timeout for Pi 5 HTTP proxy calls."""
    if method == "GET":
        return httpx.Timeout(8.0)
    if path.strip("/") == "map/connect_lidar":
        return httpx.Timeout(30.0, connect=8.0)
    return httpx.Timeout(20.0, connect=4.0)


@router.api_route(
    "/robot/pi5/{path:path}",
    methods=["GET", "POST", "PUT", "DELETE"],
    tags=TAG_OPS,
    summary="Reverse Proxy các request điều khiển phần cứng Pi 5 (tránh Mixed Content trên HTTPS)",
    dependencies=[Depends(require_admin_fast)],
)
async def proxy_pi5_hardware_api(request: Request, path: str, target_ip: Optional[str] = None):
    host = (target_ip or "").strip() or _default_pi5_host()
    target_url = f"http://{host}:8000/api/v1/{path}"
    query_items = [(k, v) for k, v in request.query_params.multi_items() if k != "target_ip"]
    if query_items:
        from urllib.parse import urlencode
        target_url = f"{target_url}?{urlencode(query_items)}"

    body = await request.body() if request.method in ["POST", "PUT", "PATCH"] else None

    # Commands such as map/connect_lidar wait for a full scan on the Pi.
    timeout = _pi5_proxy_timeout(request.method, path)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.request(
                method=request.method,
                url=target_url,
                content=body,
                headers={"Content-Type": request.headers.get("content-type", "application/json")},
            )
            return Response(
                content=resp.content,
                status_code=resp.status_code,
                media_type=resp.headers.get("content-type", "application/json"),
            )
    except Exception as exc:
        # Graceful fallback cho telemetry / status endpoint khi Pi 5 ngoai tuyen de tranh spam loi 503 tren browser console
        if request.method == "GET" and path.strip("/").lower() in {
            "system/power", "system/battery", "system/hardware_status",
        }:
            fallback_payload = {
                "status": "offline",
                "online": False,
                "power": None,
                "battery": None,
                "detail": f"Pi 5 ngoai tuyen hoac khong the ket noi ({target_url}): {exc}",
            }
            return Response(content=json.dumps(fallback_payload), status_code=200, media_type="application/json")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Không thể kết nối tới Pi 5 API ({target_url}): {exc}",
        )
