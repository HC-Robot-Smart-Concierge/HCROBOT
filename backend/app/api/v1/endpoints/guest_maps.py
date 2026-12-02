"""Guest Wayfinding & Floor Map configuration API (decoupled from ROS2/Nav2/Simulation)."""

import io
import json
import logging
import uuid
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, File, HTTPException, UploadFile, status
from pydantic import BaseModel, Field

from app.core.config import settings

logger = logging.getLogger(__name__)
router = APIRouter()

DATA_FILE = Path(__file__).resolve().parent / "data" / "guest_floor_maps.json"
UPLOAD_DIR = Path(__file__).resolve().parents[3] / "static" / "uploads" / "floor_maps"
ALLOWED_IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".svg"}
MAX_IMAGE_SIZE_BYTES = 15 * 1024 * 1024  # 15 MB


class Point2D(BaseModel):
    x: float
    y: float


class FloorConfig(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    floor_number: int = 1
    level: str = Field(..., min_length=1, max_length=40)
    name: str = Field(..., min_length=1, max_length=120)
    image: str = Field(..., min_length=1, max_length=500)
    width: int = Field(default=1840, ge=100, le=10000)
    height: int = Field(default=1174, ge=100, le=10000)
    is_ground: bool = False
    elevator_coords: Optional[Point2D] = None
    robot_coords: Optional[Point2D] = None
    ground_to_elevator_waypoints: List[Point2D] = Field(default_factory=list)


class DestinationConfig(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    name: str = Field(..., min_length=1, max_length=150)
    floor_id: str = Field(..., min_length=1, max_length=64)
    category: str = Field(default="Tiện ích", max_length=80)
    time: str = Field(default="2 Phút", max_length=40)
    distance: str = Field(default="80m", max_length=40)
    coords: Point2D
    waypoints: List[Point2D] = Field(default_factory=list)
    step1_text: Optional[str] = Field(default=None, max_length=500)
    step2_text: Optional[str] = Field(default=None, max_length=500)


class GuestMapConfig(BaseModel):
    has_custom_config: bool = False
    floors: List[FloorConfig] = Field(default_factory=list)
    destinations: List[DestinationConfig] = Field(default_factory=list)


def _read_image_dimensions(file_bytes: bytes) -> tuple[int, int]:
    """Detect image dimensions with PIL when available, fallback to default canvas size."""
    try:
        from PIL import Image

        with Image.open(io.BytesIO(file_bytes)) as img:
            w, h = img.size
            if w >= 100 and h >= 100:
                return int(w), int(h)
    except Exception:
        pass
    return 1840, 1174


def load_guest_map_config() -> GuestMapConfig:
    """Load persisted guest floor map config from JSON, or return empty default."""
    if not DATA_FILE.exists():
        return GuestMapConfig()
    try:
        raw = json.loads(DATA_FILE.read_text(encoding="utf-8"))
        return GuestMapConfig(**raw)
    except Exception as exc:
        logger.warning(f"Failed to load guest_floor_maps.json: {exc}")
        return GuestMapConfig()


CUSTOM_RAG_FILENAME = "custom_floor_wayfinding.md"


def _sync_custom_wayfinding_to_rag(config: GuestMapConfig) -> None:
    """Sync custom floor map & destinations into a dedicated RAG markdown file without touching base docs."""
    try:
        vault_dir = Path(settings.resolved_obsidian_vault_dir)
        vault_dir.mkdir(parents=True, exist_ok=True)
        rag_file = vault_dir / CUSTOM_RAG_FILENAME

        if not config.has_custom_config or not config.floors:
            if rag_file.exists():
                rag_file.unlink()
        else:
            floor_by_id = {f.id: f for f in config.floors}
            lines = [
                "# Sơ Đồ Tầng & Cơ Sở Vật Chất Khách Sạn (Cập nhật từ Admin)",
                "",
                "## Danh sách các tầng hiện có",
            ]
            for fl in sorted(config.floors, key=lambda x: x.floor_number):
                ground_note = " (Tầng Trệt - vị trí Robot đứng)" if fl.is_ground else ""
                lines.append(f"- **{fl.level}** (`{fl.name}`){ground_note}")

            lines.extend(["", "## Danh sách điểm đến & hướng dẫn chỉ đường"])
            for dest in config.destinations:
                fl = floor_by_id.get(dest.floor_id)
                floor_label = f"{fl.level} ({fl.name})" if fl else dest.floor_id
                lines.append(
                    f"- **{dest.name}** (mã bản đồ: `{dest.id}`): Nằm tại **{floor_label}**, "
                    f"nhóm {dest.category}, thời gian đi bộ khoảng {dest.time} ({dest.distance})."
                )
                if dest.step1_text or dest.step2_text:
                    steps = " ".join(part for part in [dest.step1_text, dest.step2_text] if part)
                    lines.append(f"  - Hướng dẫn: {steps}")

            rag_file.write_text("\n".join(lines) + "\n", encoding="utf-8")

        from app.services.rag.obsidian_service import obsidian_service
        obsidian_service.sync_vault_to_chroma()
    except Exception as exc:
        logger.warning(f"Skipped RAG sync for guest floor maps: {exc}")


def save_guest_map_config(config: GuestMapConfig) -> GuestMapConfig:
    """Persist guest floor map config to JSON."""
    DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
    DATA_FILE.write_text(
        json.dumps(config.model_dump(), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return config


@router.get("", response_model=GuestMapConfig, summary="Lấy cấu hình sơ đồ tầng & chỉ đường QR")
async def get_guest_map_config():
    return load_guest_map_config()


@router.put("", response_model=GuestMapConfig, summary="Lưu cấu hình sơ đồ tầng & điểm đến")
async def update_guest_map_config(payload: GuestMapConfig):
    try:
        floors = sorted(payload.floors, key=lambda f: f.floor_number)
        if floors and not any(f.is_ground for f in floors):
            floors[0].is_ground = True

        normalized = GuestMapConfig(
            has_custom_config=True if floors else False,
            floors=floors,
            destinations=payload.destinations,
        )
        saved = save_guest_map_config(normalized)
        _sync_custom_wayfinding_to_rag(saved)
        return saved
    except Exception as exc:
        logger.error(f"Error saving guest map config: {exc}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Không thể lưu cấu hình bản đồ: {str(exc)}",
        )


@router.post("/upload-image", summary="Tải lên hình ảnh sơ đồ tầng")
async def upload_floor_map_image(file: UploadFile = File(...)):
    try:
        ext = Path(file.filename or "").suffix.lower()
        if ext not in ALLOWED_IMAGE_EXTENSIONS:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Định dạng ảnh không hợp lệ. Chỉ hỗ trợ PNG, JPG, WEBP, SVG.",
            )

        file_bytes = await file.read()
        if not file_bytes:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Tệp tin tải lên rỗng.",
            )
        if len(file_bytes) > MAX_IMAGE_SIZE_BYTES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Dung lượng ảnh vượt quá 15MB.",
            )

        UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
        filename = f"floor_{uuid.uuid4().hex[:10]}{ext}"
        target_path = UPLOAD_DIR / filename
        target_path.write_bytes(file_bytes)

        width, height = _read_image_dimensions(file_bytes)
        return {
            "url": f"/static/uploads/floor_maps/{filename}",
            "filename": filename,
            "width": width,
            "height": height,
        }
    except HTTPException:
        raise
    except Exception as exc:
        logger.error(f"Error uploading floor map image: {exc}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Lỗi tải lên hình ảnh bản đồ: {str(exc)}",
        )


@router.post("/reset", response_model=GuestMapConfig, summary="Khôi phục cấu hình bản đồ mặc định")
async def reset_guest_map_config():
    try:
        if DATA_FILE.exists():
            DATA_FILE.unlink()
        empty_cfg = GuestMapConfig()
        _sync_custom_wayfinding_to_rag(empty_cfg)
        return empty_cfg
    except Exception as exc:
        logger.error(f"Error resetting guest map config: {exc}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Không thể khôi phục cấu hình mặc định: {str(exc)}",
        )
