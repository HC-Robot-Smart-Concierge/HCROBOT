"""Guest Wayfinding & Floor Map configuration API (decoupled from ROS2/Nav2/Simulation)."""

import asyncio
import io
import json
import logging
import math
import os
import re
import shutil
import uuid
from pathlib import Path
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field, field_validator, model_validator

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.api.v1.endpoints.auth import get_current_user

logger = logging.getLogger(__name__)
router = APIRouter()

DATA_FILE = Path(__file__).resolve().parent / "data" / "guest_floor_maps.json"
BACKUP_FILE = DATA_FILE.with_name(DATA_FILE.name + ".bak")  # bản ngay trước lần lưu/khôi phục gần nhất
# Bản đồ mặc định của dự án (có trong git): dùng khi máy chưa lưu cấu hình riêng hoặc vừa bấm "Khôi phục mặc định"
DEFAULT_FILE = DATA_FILE.with_name("guest_floor_maps.default.json")
# Phải trùng thư mục app.mount("/static") trong main.py (backend/static), nếu lệch thì ảnh tải lên bị 404
UPLOAD_DIR = Path(__file__).resolve().parents[4] / "static" / "uploads" / "floor_maps"
# Không nhận SVG: SVG phục vụ cùng tên miền có thể chứa script (XSS khi mở trực tiếp link ảnh)
ALLOWED_IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}
PIL_FORMATS = {".png": {"PNG"}, ".jpg": {"JPEG", "MPO"}, ".jpeg": {"JPEG", "MPO"}, ".webp": {"WEBP"}}
MAX_IMAGE_SIZE_BYTES = 15 * 1024 * 1024  # 15 MB
MAX_FLOORS = 30
MAX_DESTINATIONS = 300
MAX_WAYPOINTS = 60
COORD_LIMIT = 20000.0
# Ảnh dọc được vẽ lại có thể kéo khung rộng / hẹp hơn ảnh ngang xoay 90° (điểm đặt theo phần trăm nên vẫn khớp);
# chỉ chặn khi lệch quá xa, ví dụ tải nhầm ảnh ngang vào ô ảnh dọc
PORTRAIT_RATIO_TOLERANCE = 0.35

_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
# Ảnh sơ đồ: đường dẫn nội bộ (/maps/..., /static/uploads/...) hoặc http(s)
_IMAGE_RE = re.compile(r"^(?:/(?!/)[^\\<>\"'\r\n]*|https?://[^\s<>\"']+)$")
_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_save_lock = asyncio.Lock()


def _clean_line(value: Optional[str]) -> Optional[str]:
    """Chữ hiển thị/ghi vào md: bỏ ký tự điều khiển, xuống dòng và dấu comment HTML
    (tránh phá mục đánh dấu GUEST_MAP_SYNC trong file md hoặc chèn thêm mục giả vào RAG)."""
    if value is None:
        return None
    text = _CTRL_RE.sub("", str(value))
    text = re.sub(r"\s*[\r\n]+\s*", " ", text)
    text = text.replace("<!--", "").replace("-->", "")
    return text.strip()


def _check_id(value: str) -> str:
    value = (value or "").strip()
    if not _ID_RE.match(value):
        raise ValueError("Mã chỉ gồm chữ không dấu, số, '_' hoặc '-' (tối đa 64 ký tự)")
    return value


class Point2D(BaseModel):
    x: float
    y: float

    @field_validator("x", "y")
    @classmethod
    def _finite(cls, v: float) -> float:
        if not math.isfinite(v) or abs(v) > COORD_LIMIT:
            raise ValueError("Toạ độ không hợp lệ")
        return v


class FloorConfig(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    floor_number: int = 1
    level: str = Field(..., min_length=1, max_length=40)
    name: str = Field(..., min_length=1, max_length=120)
    image: str = Field(..., min_length=1, max_length=500)
    image_vi: Optional[str] = Field(default=None, max_length=500)
    width: int = Field(default=1840, ge=100, le=10000)
    height: int = Field(default=1174, ge=100, le=10000)
    # Ảnh dọc (tuỳ chọn): ảnh ngang xoay 90°, chữ/icon vẽ đứng thẳng. Không có toạ độ riêng:
    # điểm (x, y) của ảnh ngang nằm trên ảnh dọc theo phần trăm, tuỳ chiều xoay:
    #   cw  (thang máy bên phải ảnh ngang -> dưới ảnh dọc): ((H - y) / H, x / W)
    #   ccw (thang máy bên phải ảnh ngang -> trên ảnh dọc): (y / H, (W - x) / W)
    image_portrait: Optional[str] = Field(default=None, max_length=500)
    portrait_width: Optional[int] = Field(default=None, ge=100, le=10000)
    portrait_height: Optional[int] = Field(default=None, ge=100, le=10000)
    portrait_rotation: Literal["cw", "ccw"] = "cw"
    is_ground: bool = False
    elevator_coords: Optional[Point2D] = None
    robot_coords: Optional[Point2D] = None
    ground_to_elevator_waypoints: List[Point2D] = Field(default_factory=list, max_length=MAX_WAYPOINTS)

    @field_validator("id")
    @classmethod
    def _id(cls, v: str) -> str:
        return _check_id(v)

    @field_validator("level", "name")
    @classmethod
    def _text(cls, v: str) -> str:
        cleaned = _clean_line(v)
        if not cleaned:
            raise ValueError("Không được để trống")
        return cleaned

    @field_validator("image")
    @classmethod
    def _image(cls, v: str) -> str:
        v = (v or "").strip()
        if not _IMAGE_RE.match(v) or ".." in v:
            raise ValueError("Đường dẫn ảnh sơ đồ không hợp lệ")
        return v

    @field_validator("image_portrait", "image_vi")
    @classmethod
    def _image_portrait(cls, v: Optional[str]) -> Optional[str]:
        v = (v or "").strip()
        if not v:
            return None
        if not _IMAGE_RE.match(v) or ".." in v:
            raise ValueError("Đường dẫn ảnh sơ đồ không hợp lệ")
        return v

    @model_validator(mode="after")
    def _portrait_matches(self) -> "FloorConfig":
        if not self.image_portrait:
            self.portrait_width = None
            self.portrait_height = None
            return self
        if not self.portrait_width or not self.portrait_height:
            raise ValueError(f"{self.level}: thiếu kích thước ảnh dọc")
        # Ảnh dọc ≈ ảnh ngang xoay 90°: rộng/cao gần bằng cao/rộng của ảnh ngang (cho phép kéo khung khi vẽ lại)
        expected = self.height / self.width
        actual = self.portrait_width / self.portrait_height
        if abs(actual - expected) / expected > PORTRAIT_RATIO_TOLERANCE:
            raise ValueError(
                f"{self.level}: ảnh dọc {self.portrait_width}x{self.portrait_height} quá khác ảnh ngang "
                f"{self.width}x{self.height} xoay 90° (tỉ lệ gần {self.height}:{self.width})"
            )
        return self


class DestinationConfig(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    name: str = Field(..., min_length=1, max_length=150)
    floor_id: str = Field(..., min_length=1, max_length=64)
    category: str = Field(default="Tiện ích", max_length=80)
    time: str = Field(default="2 Phút", max_length=40)
    distance: str = Field(default="80m", max_length=40)
    coords: Point2D
    waypoints: List[Point2D] = Field(default_factory=list, max_length=MAX_WAYPOINTS)
    step1_text: Optional[str] = Field(default=None, max_length=500)
    step2_text: Optional[str] = Field(default=None, max_length=500)
    # Lời chỉ đường tiếng Anh Admin tự nhập (để trống => dùng bản tự sinh tiếng Anh)
    step1_text_en: Optional[str] = Field(default=None, max_length=500)
    step2_text_en: Optional[str] = Field(default=None, max_length=500)
    # Lời chỉ đường tự sinh từ đường vẽ (backend tính lại mỗi lần đọc/lưu, client gửi lên cũng bị ghi đè)
    auto_step1_text: Optional[str] = None
    auto_step2_text: Optional[str] = None
    auto_step1_text_en: Optional[str] = None
    auto_step2_text_en: Optional[str] = None

    @field_validator("id", "floor_id")
    @classmethod
    def _ids(cls, v: str) -> str:
        return _check_id(v)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        cleaned = _clean_line(v)
        if not cleaned:
            raise ValueError("Tên điểm đến không được để trống")
        return cleaned

    @field_validator("category", "time", "distance", "step1_text", "step2_text", "step1_text_en", "step2_text_en")
    @classmethod
    def _texts(cls, v: Optional[str]) -> Optional[str]:
        return _clean_line(v)


class GuestMapConfig(BaseModel):
    has_custom_config: bool = False
    # True: đang dùng bản đồ mặc định của dự án (chưa lưu cấu hình riêng trên máy này)
    is_project_default: bool = False
    floors: List[FloorConfig] = Field(default_factory=list, max_length=MAX_FLOORS)
    destinations: List[DestinationConfig] = Field(default_factory=list, max_length=MAX_DESTINATIONS)

    @model_validator(mode="after")
    def _consistent(self) -> "GuestMapConfig":
        floor_ids = [f.id for f in self.floors]
        if len(set(floor_ids)) != len(floor_ids):
            raise ValueError("Có 2 tầng trùng mã")
        dest_ids = [d.id for d in self.destinations]
        dup = {i for i in dest_ids if dest_ids.count(i) > 1}
        if dup:
            raise ValueError(f"Mã điểm đến bị trùng: {', '.join(sorted(dup))}")
        orphan = [d.id for d in self.destinations if d.floor_id not in set(floor_ids)]
        if orphan:
            raise ValueError(f"Điểm đến thuộc tầng không tồn tại: {', '.join(orphan)}")
        return self


async def require_guest_map_admin(current_user=Depends(get_current_user)):
    """Chỉ Admin được sửa sơ đồ: dữ liệu này đi thẳng vào kiosk, trang QR, Knowledge Vault (RAG) và Fast-Path."""
    if getattr(current_user, "default_dashboard", None) != "admin_portal":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Chỉ quản trị viên được sửa sơ đồ tầng")
    return current_user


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


def _with_route_texts(config: "GuestMapConfig") -> "GuestMapConfig":
    """Đường vẽ => lời chỉ đường (auto_step*_text) cho mọi điểm đến."""
    from app.services.guest_map_routes import apply_route_texts

    return apply_route_texts(config)


def load_default_guest_map_config() -> GuestMapConfig:
    """Bản đồ mặc định của dự án; thiếu / hỏng file => rỗng (kiosk dùng bản đồ mẫu trong code)."""
    if DEFAULT_FILE.exists():
        try:
            raw = json.loads(DEFAULT_FILE.read_text(encoding="utf-8"))
            raw["has_custom_config"] = bool(raw.get("floors"))
            raw["is_project_default"] = True
            return _with_route_texts(GuestMapConfig(**raw))
        except Exception as exc:
            logger.warning(f"Failed to load {DEFAULT_FILE.name}: {exc}")
    return GuestMapConfig()


def load_guest_map_config() -> GuestMapConfig:
    """Đọc cấu hình đã lưu; file hỏng => thử bản sao lưu gần nhất trước khi về mặc định.
    Chưa cấu hình / vừa khôi phục mặc định (không có file chính) => bản đồ mặc định của dự án, không đọc .bak."""
    if not DATA_FILE.exists():
        return load_default_guest_map_config()
    for path in (DATA_FILE, BACKUP_FILE):
        if not path.exists():
            continue
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            return _with_route_texts(GuestMapConfig(**raw))
        except Exception as exc:
            logger.warning(f"Failed to load {path.name}: {exc}")
    return load_default_guest_map_config()


def _sync_custom_wayfinding_to_rag(config: GuestMapConfig) -> None:
    """Ghi sơ đồ tầng & điểm đến vào 2 file md chính của Knowledge Vault (mục 14) rồi cập nhật ChromaDB."""
    try:
        from app.services.rag.guest_map_sync import sync_guest_map_to_vault

        sync_guest_map_to_vault(config)
    except Exception as exc:
        logger.warning(f"Skipped RAG sync for guest floor maps: {exc}")


async def _sync_fast_path_scenarios(db: AsyncSession, config: GuestMapConfig) -> None:
    """Điểm đến mới => kịch bản Fast-Path chỉ đường (tab Fast-Path Scenarios). Lỗi không chặn việc lưu bản đồ."""
    try:
        from app.services.ai.guest_map_scenarios import sync_guest_map_scenarios

        await sync_guest_map_scenarios(db, config)
    except Exception as exc:
        await db.rollback()
        logger.warning(f"Skipped Fast-Path scenario sync for guest floor maps: {exc}")


def save_guest_map_config(config: GuestMapConfig) -> GuestMapConfig:
    """Ghi JSON kiểu nguyên tử (file tạm rồi thay), có sao lưu bản trước: mất điện giữa chừng không làm hỏng file."""
    DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = DATA_FILE.with_name(DATA_FILE.name + ".tmp")
    data = config.model_dump()
    data.pop("is_project_default", None)
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    if DATA_FILE.exists():
        shutil.copyfile(DATA_FILE, BACKUP_FILE)
    os.replace(tmp, DATA_FILE)
    return config


@router.get("", response_model=GuestMapConfig, summary="Lấy cấu hình sơ đồ tầng & chỉ đường QR")
async def get_guest_map_config():
    return load_guest_map_config()


@router.put("", response_model=GuestMapConfig, summary="Lưu cấu hình sơ đồ tầng & điểm đến (Admin)")
async def update_guest_map_config(
    payload: GuestMapConfig,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(require_guest_map_admin),
):
    # Khoá: 2 lần lưu cùng lúc không ghi đè chéo file JSON / md / kịch bản Fast-Path
    async with _save_lock:
        try:
            floors = sorted(payload.floors, key=lambda f: f.floor_number)
            grounds = [f for f in floors if f.is_ground]
            for extra in grounds[1:]:  # chỉ 1 Tầng Trệt (vị trí Robot)
                extra.is_ground = False
            if floors and not grounds:
                floors[0].is_ground = True

            normalized = _with_route_texts(GuestMapConfig(
                has_custom_config=bool(floors),
                floors=floors,
                destinations=payload.destinations,
            ))
            saved = await run_in_threadpool(save_guest_map_config, normalized)
            # Ghi md + nạp lại ChromaDB khá nặng => chạy ngoài event loop
            await run_in_threadpool(_sync_custom_wayfinding_to_rag, saved)
            await _sync_fast_path_scenarios(db, saved)
            return saved
        except Exception as exc:
            logger.exception(f"Error saving guest map config: {exc}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Không thể lưu cấu hình bản đồ, xem log máy chủ.",
            )


@router.post("/upload-image", summary="Tải lên hình ảnh sơ đồ tầng (Admin)")
async def upload_floor_map_image(
    file: UploadFile = File(...),
    _admin=Depends(require_guest_map_admin),
):
    ext = Path(file.filename or "").suffix.lower()
    if ext not in ALLOWED_IMAGE_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Định dạng ảnh không hợp lệ. Chỉ hỗ trợ PNG, JPG, WEBP.",
        )

    # Đọc tối đa giới hạn + 1 byte, không nạp cả tệp quá lớn vào RAM
    file_bytes = await file.read(MAX_IMAGE_SIZE_BYTES + 1)
    if not file_bytes:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Tệp tin tải lên rỗng.")
    if len(file_bytes) > MAX_IMAGE_SIZE_BYTES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Dung lượng ảnh vượt quá 15MB.")

    # Kiểm tra nội dung thật là ảnh đúng định dạng (không tin đuôi tệp)
    try:
        from PIL import Image

        with Image.open(io.BytesIO(file_bytes)) as img:
            fmt = (img.format or "").upper()
            img.verify()
    except ImportError:
        fmt = None
    except Exception:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Tệp tải lên không phải ảnh hợp lệ.")
    if fmt is not None and fmt not in PIL_FORMATS[ext]:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Nội dung ảnh không khớp đuôi tệp.")

    try:
        UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
        filename = f"floor_{uuid.uuid4().hex[:10]}{ext}"
        (UPLOAD_DIR / filename).write_bytes(file_bytes)
    except Exception as exc:
        logger.exception(f"Error uploading floor map image: {exc}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Lỗi lưu hình ảnh bản đồ, xem log máy chủ.",
        )

    width, height = _read_image_dimensions(file_bytes)
    return {
        "url": f"/static/uploads/floor_maps/{filename}",
        "filename": filename,
        "width": width,
        "height": height,
    }


@router.post("/reset", response_model=GuestMapConfig, summary="Khôi phục cấu hình bản đồ mặc định (Admin)")
async def reset_guest_map_config(
    db: AsyncSession = Depends(get_db),
    _admin=Depends(require_guest_map_admin),
):
    async with _save_lock:
        try:
            if DATA_FILE.exists():
                # Không xoá hẳn: chuyển thành .bak để lấy lại được nếu bấm nhầm
                os.replace(DATA_FILE, BACKUP_FILE)
            default_cfg = load_default_guest_map_config()
            await run_in_threadpool(_sync_custom_wayfinding_to_rag, default_cfg)
            await _sync_fast_path_scenarios(db, default_cfg)
            return default_cfg
        except Exception as exc:
            logger.exception(f"Error resetting guest map config: {exc}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Không thể khôi phục cấu hình mặc định, xem log máy chủ.",
            )
