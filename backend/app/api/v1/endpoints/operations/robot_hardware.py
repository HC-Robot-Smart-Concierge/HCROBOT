"""Robot teleop movement, Pi 5 camera/WebRTC signaling, and hardware API proxy routes."""

import asyncio
import json
import socket
from urllib.parse import urljoin
from typing import Literal, Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from app.api.v1.endpoints.auth import require_admin

from app.core.config import settings
from app.interceptors import RouteInterceptor, audit_action, measure_performance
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
    "stop": "stop", "x": "stop", "space": "stop", "": "stop",
}


class RobotMoveCommand(BaseModel):
    command: str
    target_ip: Optional[str] = "100.93.152.7"
    port: Optional[int] = 9999
    speed: Optional[int] = None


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


@router.post("/robot/control", tags=TAG_OPS, summary="Điều khiển di chuyển HCRobot (UDP Remote)", dependencies=[Depends(require_admin)])
@audit_action(action="ROBOT_MOVE", resource_type="ROBOT", default_actor_id="operator")
@measure_performance(action_name="control_robot_movement", slow_threshold_ms=300.0)
async def control_robot_movement(cmd: RobotMoveCommand):
    """Gửi lệnh di chuyển qua UDP tới Raspberry Pi 5 tích hợp fail-safe siêu âm và PWM speed."""
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.settimeout(0.5)
        target_host = cmd.target_ip or "100.93.152.7"
        target_port = cmd.port or 9999

        raw_cmd = cmd.command.lower().strip()
        if cmd.speed is not None:
            spd_val = max(20, min(100, int(cmd.speed)))
            sock.sendto(f"speed:{spd_val}".encode("utf-8"), (target_host, target_port))

        if raw_cmd.startswith("speed:") or raw_cmd.startswith("speed_"):
            sock.sendto(raw_cmd.encode("utf-8"), (target_host, target_port))
            sock.close()
            return {"status": "ok", "speed_set": raw_cmd, "target": f"{target_host}:{target_port}"}

        cmd_str = _MOTION_MAP.get(raw_cmd, "stop")
        sock.sendto(cmd_str.encode("utf-8"), (target_host, target_port))
        sock.close()
        return {
            "status": "ok",
            "command_sent": cmd_str,
            "speed": cmd.speed,
            "target": f"{target_host}:{target_port}",
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Không thể gửi lệnh di chuyển tới Pi 5: {e}")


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
                async for chunk in response.aiter_raw(chunk_size=2048):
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


@router.get(
    "/robot/camera/health",
    tags=TAG_OPS,
    summary="Kiểm tra trạng thái kết nối Camera Stream Pi 5",
)
async def check_camera_health(
    target_ip: Optional[str] = "100.93.152.7",
    port: Optional[int] = 8554,
):
    """Kiểm tra xem service camera_stream.py trên Pi 5 có đang online không."""
    pi_health_url = f"http://{target_ip}:{port}/health"
    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            resp = await client.get(pi_health_url)
            if resp.status_code == 200:
                return {"online": True, "details": resp.json()}
    except Exception as e:
        return {"online": False, "error": str(e)}
    return {"online": False}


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


@router.get("/robot/power", tags=TAG_OPS, summary="Đọc trạng thái pin ước tính từ Pi 5 (an toàn qua HTTPS)")
async def get_robot_power_status():
    """Public read-only proxy for Pi 5 battery telemetry so HTTPS kiosks never hit Mixed Content."""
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
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=5.0, read=20.0, write=5.0, pool=5.0)) as client:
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
    dependencies=[Depends(require_admin)],
)
async def proxy_pi5_hardware_api(request: Request, path: str):
    target_url = f"http://100.93.152.7:8000/api/v1/{path}"
    if request.url.query:
        target_url = f"{target_url}?{request.url.query}"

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
        if request.method == "GET" and any(k in path.lower() for k in ["system/power", "system/battery"]):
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
