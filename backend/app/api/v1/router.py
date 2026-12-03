import logging
from fastapi import APIRouter
from app.api.v1.endpoints import ai, scenarios, rag, operations, auth, logs, workflows, advertisements, guest_nav_layout, guest_maps
from app.api.v1.endpoints import workflow_simulation
from app.interceptors import RouteInterceptor
from app.schemas.response import (
    AUTH_RESPONSES,
    BUSINESS_ERROR_RESPONSES,
    NOT_FOUND_RESPONSES,
    SECURED_CRUD_RESPONSES,
)

logger = logging.getLogger(__name__)

api_router = APIRouter(route_class=RouteInterceptor)

# Swagger UI API Docs organized by Department with contextual Response Codes
api_router.include_router(
    auth.router,
    prefix="/auth",
    tags=["01. Xác thực Hệ thống & JWT (Authentication)"],
)

api_router.include_router(
    ai.router,
    prefix="/ai",
    tags=["02. Trợ lý Giọng nói AI (Ollama Voice Engine)"],
    responses=BUSINESS_ERROR_RESPONSES,
)

api_router.include_router(
    scenarios.router,
    prefix="/ai/scenarios",
    tags=["02. Trợ lý Giọng nói AI (Ollama Voice Engine)"],
    responses={**BUSINESS_ERROR_RESPONSES, **NOT_FOUND_RESPONSES},
)

try:
    from app.api.v1.endpoints import map as map_endpoint
    api_router.include_router(
        map_endpoint.router,
        prefix="/map",
        tags=["03. Định vị & Bản đồ LiDAR SLAM (Robot Navigation)"],
        responses={**BUSINESS_ERROR_RESPONSES, **NOT_FOUND_RESPONSES},
    )
except Exception as e_map:
    logger.warning(f"[Router] Map router skipped due to hardware/map init error: {e_map}")

api_router.include_router(
    workflows.router,
    prefix="/workflows",
    tags=["03. Định vị & Bản đồ LiDAR SLAM (Robot Navigation)"],
    responses={**BUSINESS_ERROR_RESPONSES, **NOT_FOUND_RESPONSES},
)
api_router.include_router(workflow_simulation.router, prefix="/workflows", tags=["Workflow Simulator"])

api_router.include_router(
    rag.router,
    prefix="/rag",
    tags=["04. Cơ sở Tri thức & RAG Lễ tân (Knowledge Base & RAG)"],
    responses={**BUSINESS_ERROR_RESPONSES, **NOT_FOUND_RESPONSES},
)

# Toàn bộ các bộ phận vận hành khách sạn (Lễ tân, Buồng phòng, Bếp, Robot, Admin, ...)
api_router.include_router(
    operations.router,
    prefix="/operations",
    responses=SECURED_CRUD_RESPONSES,
)

# Nhật ký & Audit Trail
api_router.include_router(
    logs.router,
    tags=["17. Nhật ký Vận hành & Audit Trail (Logging & Trace)"],
    responses={**AUTH_RESPONSES, **NOT_FOUND_RESPONSES},
)

# Quản lý Quảng cáo & Truyền thông Robot (Cloudinary)
api_router.include_router(
    advertisements.router,
    prefix="/advertisements",
    tags=["18. Quản lý Quảng cáo & Truyền thông Robot (Advertisements & Media)"],
    responses={**BUSINESS_ERROR_RESPONSES, **NOT_FOUND_RESPONSES},
)

# Layout 2D chỉ đường cho khách, vẽ chồng lên map Nav2 (bảng riêng, không đụng dữ liệu tự hành)
api_router.include_router(
    guest_nav_layout.router,
    prefix="/guest-nav",
    tags=["19. Layout chỉ đường khách trên map Nav2 (Guest Nav Layout)"],
)

# Quản lý Sơ đồ Tầng & Chỉ đường QR cho Khách (tách biệt ROS2/Costmap)
api_router.include_router(
    guest_maps.router,
    prefix="/guest-maps",
    tags=["20. Quản lý Sơ đồ Tầng & Chỉ đường QR (Guest Wayfinding)"],
    responses={**BUSINESS_ERROR_RESPONSES, **NOT_FOUND_RESPONSES},
)
