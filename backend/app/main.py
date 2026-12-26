import asyncio
import logging
import os
from contextlib import asynccontextmanager

from pathlib import Path
from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.core.config import settings
from app.api.v1.router import api_router
from app.middlewares import register_middlewares
from app.schemas.response import GLOBAL_RESPONSES, setup_openapi_response_schemas

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    from app.services.robot_maintenance_scheduler import robot_maintenance_loop
    from app.services.workflow_runtime import workflow_runtime
    workflow_worker_started = False
    battery_alert_task = None
    rplidar_service = None
    try:
        from app.services.hardware.rplidar_service import rplidar_service as _rplidar_service
        rplidar_service = _rplidar_service
    except Exception as e_lidar:
        logger.warning(f"[WARN] RPLidarService unavailable at startup: {e_lidar}")
    from app.core.database import init_db

    # 1. Initialize tables only. Seed data is loaded explicitly from scripts/.
    try:
        await init_db()
        logger.info("[OK] Database connection & schema verified.")
        workflow_runtime.start()
        workflow_worker_started = True
        from app.core.database import AsyncSessionLocal
        from app.repositories.support_request_repository import ensure_taxi_catalog_entities
        from app.services.ai.scenario_service import scenario_service
        from app.services.ai.guest_information import warm_up_guest_information_audio
        from app.services.ai.tts_service import tts_service
        from app.services.rag.room_sync_service import sync_rooms_with_rag
        from app.services.rag.facility_ads_sync import (
            seed_default_facility_ads_if_empty,
            sync_facility_ads_to_rag,
        )
        from app.services.rag.chroma import warm_up_rag_index
        async with AsyncSessionLocal() as db_session:
            await ensure_taxi_catalog_entities(db_session, backfill_orphans=True)
            await db_session.commit()
            await scenario_service.initialize_cache(db_session)
            await sync_rooms_with_rag(db_session)
            await seed_default_facility_ads_if_empty(db_session)
            await sync_facility_ads_to_rag(db_session)
        asyncio.create_task(warm_up_rag_index())
        asyncio.create_task(tts_service.warm_up_common_phrases())
        asyncio.create_task(warm_up_guest_information_audio())
        from app.services.robot_battery_alerts import battery_alert_loop
        battery_alert_task = asyncio.create_task(battery_alert_loop())
    except Exception as e:
        logger.warning(f"[WARN] Could not auto-initialize DB on startup (is PostgreSQL running?): {e}")

    # 2. Thông báo sẵn sàng kèm link truy cập Swagger / Redoc
    logger.info("=" * 60)
    logger.info("[INFO] %s DA KHOI DONG THANH CONG!", settings.PROJECT_NAME)
    logger.info("Swagger UI (Test API): http://localhost:8000/docs")
    logger.info("ReDoc (Tai lieu):     http://localhost:8000/redoc")
    logger.info("Health Check:          http://localhost:8000/health")
    logger.info("=" * 60)

    robot_maintenance_task = asyncio.create_task(robot_maintenance_loop())
    try:
        from app.services.robot_stuck_alerts import (
            schedule_stuck_alert_from_thread,
            set_event_loop as set_stuck_alert_loop,
        )
        set_stuck_alert_loop(asyncio.get_running_loop())
    except Exception as e_stuck_init:
        logger.warning(f"[WARN] Robot stuck alert loop init skipped: {e_stuck_init}")

    try:
        from app.services.hardware.mqtt_bridge import mqtt_bridge
        from app.services.robot_stuck_alerts import schedule_stuck_alert_from_thread

        def _on_mqtt_robot_alert(payload: dict) -> None:
            alert_type = str(payload.get("alert_type") or payload.get("type") or "stuck").strip().lower()
            if alert_type != "stuck":
                return
            schedule_stuck_alert_from_thread(
                str(payload.get("reason") or "Robot bị kẹt do vật cản, không thể tự thoát."),
                robot_id=payload.get("robot_id"),
                source=str(payload.get("source") or "pi5_nav"),
                pose=payload.get("pose") if isinstance(payload.get("pose"), dict) else None,
                location=payload.get("location"),
                details=payload.get("details") if isinstance(payload.get("details"), dict) else None,
            )

        mqtt_bridge.set_alert_callback(_on_mqtt_robot_alert)
        mqtt_bridge.start()
    except Exception as e_mqtt_start:
        logger.warning(f"[WARN] MQTT bridge startup skipped: {e_mqtt_start}")
    from app.services.hardware.pi_sync import pi_sync
    pi_sync_task = asyncio.create_task(pi_sync.run())
    try:
        yield
    finally:
        pi_sync_task.cancel()
        await asyncio.gather(pi_sync_task, return_exceptions=True)
        robot_maintenance_task.cancel()
        await asyncio.gather(robot_maintenance_task, return_exceptions=True)
        try:
            from app.services.hardware.mqtt_bridge import mqtt_bridge
            mqtt_bridge.set_alert_callback(None)
            mqtt_bridge.stop()
        except Exception:
            pass
        try:
            from app.services.robot_stuck_alerts import set_event_loop as set_stuck_alert_loop
            set_stuck_alert_loop(None)
        except Exception:
            pass
    if battery_alert_task is not None:
        battery_alert_task.cancel()
    if workflow_worker_started:
        await workflow_runtime.close()
    try:
        from app.services.cache.redis_service import redis_service
        await redis_service.close()
    except Exception as e_redis_close:
        logger.debug(f"Redis shutdown close: {e_redis_close}")
    try:
        from app.services.ai.translation_service import translation_service
        await translation_service.close()
    except Exception as e_trans_close:
        logger.debug(f"Translation service shutdown close: {e_trans_close}")
    if rplidar_service is not None:
        try:
            rplidar_service.stop()
        except Exception:
            pass


tags_metadata = [
    {"name": "00. Trạng thái Máy chủ (System Health)"},
    {"name": "01. Xác thực Hệ thống & JWT (Authentication)"},
    {"name": "02. Trợ lý Giọng nói AI (Ollama Voice Engine)"},
    {"name": "03. Định vị & Bản đồ LiDAR SLAM (Robot Navigation)"},
    {"name": "04. Cơ sở Tri thức & RAG Lễ tân (Knowledge Base & RAG)"},
    {"name": "05. Bộ phận Lễ tân & Đặt phòng (Front Desk & Reception)"},
    {"name": "07. Bộ phận Hành lý & Tiền sảnh (Bell Services)"},
    {"name": "08. Bộ phận Kỹ thuật & Bảo trì (Facility Maintenance)"},
    {"name": "09. Bộ phận Phục vụ phòng (Room Service)"},
    {"name": "10. Bộ phận Bếp & Ẩm thực (Kitchen Operations & Menus)"},
    {"name": "11. Bộ phận Đặt xe & Vận chuyển (Taxi & Transportation)"},
    {"name": "12. Bộ phận Trợ lý Concierge & Live Call (Concierge & Live Support)"},
    {"name": "13. Quản lý Phòng ban & Tài khoản (Departments & Accounts)"},
    {"name": "14. Quản lý Chung & Điều phối Nghiệp vụ (Operations & Directives)"},
    {"name": "15. Trung tâm Điều hành & Quản trị (Admin & Human Support)"},
    {"name": "16. Thông báo Hệ thống (Notifications)"},
    {"name": "17. Nhật ký Vận hành & Audit Trail (Logging & Trace)"},
]


app = FastAPI(
    title=settings.PROJECT_NAME,
    description="Central Backend Server cho Hệ thống Robot Trợ lý Dịch vụ Khách sạn (HCRobot) dùng Ollama LLM Local & FastAPI",
    version="1.0.0",
    openapi_tags=tags_metadata,
    docs_url="/docs",
    redoc_url="/redoc",
    lifespan=lifespan,
    responses=GLOBAL_RESPONSES,
)


# Đăng ký hệ thống Middleware (Security Headers, Latency Tracking, Error Handling, Tracing, CORS)
register_middlewares(app)

# Mount Static Files for Uploads and Media
_STATIC_DIR = Path(__file__).resolve().parent.parent / "static"
os.makedirs(_STATIC_DIR / "uploads", exist_ok=True)
os.makedirs(_STATIC_DIR / "audio_cache", exist_ok=True)
app.mount("/static", StaticFiles(directory=str(_STATIC_DIR)), name="static")
app.mount("/api/v1/static", StaticFiles(directory=str(_STATIC_DIR)), name="api_static")

# Mount Guest Map static assets (/maps/*.png & /map.html) over clean HTTP (Port 8000)
# Giúp điện thoại quét QR qua Wi-Fi / Tailscale mở thẳng bản đồ tức thì, không bị cảnh báo SSL tự ký hay kẹt Service Worker cũ ở port 3000
_FRONTEND_PUBLIC_DIR = Path(__file__).resolve().parents[2] / "frontend" / "public"
_MAPS_DIR = _FRONTEND_PUBLIC_DIR / "maps"
_MAP_HTML_FILE = _FRONTEND_PUBLIC_DIR / "map.html"
if _MAPS_DIR.is_dir():
    app.mount("/maps", StaticFiles(directory=str(_MAPS_DIR)), name="guest_maps")


@app.api_route("/map.html", methods=["GET", "HEAD"], include_in_schema=False)
@app.api_route("/map", methods=["GET", "HEAD"], include_in_schema=False)
async def serve_guest_qr_map():
    return FileResponse(
        str(_MAP_HTML_FILE),
        media_type="text/html; charset=utf-8",
        headers={"Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"},
    )

# Attach Routers
app.include_router(api_router, prefix="/api/v1")

# Chuẩn hóa toàn bộ OpenAPI Response Schemas (400, 401, 403, 404, 500)
setup_openapi_response_schemas(app)


@app.get("/health", tags=["00. Trạng thái Máy chủ (System Health)"], summary="Kiểm tra trạng thái kết nối máy chủ (Health)")
async def health_check():
    return {
        "status": "online",
        "system": settings.PROJECT_NAME,
        "llm_provider": settings.LLM_PROVIDER,
        "active_llm_model": settings.active_llm_model,
        "gemini_active": settings.is_gemini_active,
        "ollama_host": settings.OLLAMA_HOST,
        "ollama_model": settings.OLLAMA_MODEL,
    }



