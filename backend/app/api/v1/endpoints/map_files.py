"""Map file storage, PGM synthesis, ZIP download, and SLAM layout inspection endpoints."""

import asyncio
import io
import json
import logging
import os
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Any, List, Optional

import yaml
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.exc import ProgrammingError, SQLAlchemyError

from app.api.v1.endpoints.auth import require_admin
from app.core.config import settings
from app.models.map import SavedPhysicalMap
from app.names import normalized_name
from app.repositories import MapRepository, get_map_repository
from app.services.hardware.ros2_runtime_service import Ros2RuntimeService, ros2_runtime_service
from app.services.hardware.rplidar_service import MAPS_DIR, rplidar_service
from app.services.physical_map_storage import (
    MapNameConflict, MapStorageError, MapVersionConflict, cached_map_files, delete_published_map,
    map_write_lock, reserve_map_name,
)
from app.services.system_settings_service import (
    get_default_physical_map_id,
    set_default_physical_map_id,
)

logger = logging.getLogger(__name__)
router = APIRouter()


class SetDefaultMapRequest(BaseModel):
    map_id: str


def _sanitize_map_name(map_name: str, fallback: str = "") -> str:
    safe_name = "".join(c for c in map_name if c.isalnum() or c in ("_", "-")).strip()
    return safe_name or fallback


def get_robot_maps_dir() -> str:
    candidates = [
        os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", "robot", "maps")),
        os.path.abspath(os.path.join(os.getcwd(), "..", "robot", "maps")),
        os.path.abspath(os.path.join(os.getcwd(), "robot", "maps")),
    ]
    return next((c for c in candidates if os.path.exists(c)), candidates[0])


def get_static_maps_dir() -> str:
    candidates = [
        os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "static", "maps")),
        os.path.abspath(os.path.join(os.getcwd(), "static", "maps")),
    ]
    return next((c for c in candidates if os.path.exists(c)), candidates[0])


def require_available_local_map_name(map_id: str, name: str) -> None:
    keys = {normalized_name(map_id), normalized_name(name)}
    folders = {Path(folder).resolve() for folder in (get_robot_maps_dir(), get_static_maps_dir(), MAPS_DIR)}
    for folder in folders:
        if not folder.is_dir():
            continue
        for path in folder.iterdir():
            suffix = path.suffix.lower()
            if suffix not in {".yaml", ".pgm", ".json"}:
                continue
            if normalized_name(path.stem) in keys:
                raise MapNameConflict(name)
            if suffix == ".json":
                try:
                    with path.open(encoding="utf-8") as file:
                        metadata = json.load(file)
                except (OSError, ValueError):
                    continue
                if isinstance(metadata, dict) and any(
                    isinstance(value, str) and normalized_name(value) in keys
                    for value in (metadata.get("name"), metadata.get("map_id"))
                ):
                    raise MapNameConflict(name)


def _layout_sort_timestamp(entry: dict) -> float:
    raw = entry.get("updated_at")
    if isinstance(raw, datetime):
        dt = raw if raw.tzinfo is not None else raw.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    if isinstance(raw, str) and raw.strip():
        try:
            dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.timestamp()
        except ValueError:
            pass
    return 0.0


async def _cloud_layouts(repo: MapRepository) -> list[dict]:
    try:
        rows = await repo.db.scalars(
            select(SavedPhysicalMap).order_by(SavedPhysicalMap.updated_at.desc(), SavedPhysicalMap.id)
        )
    except ProgrammingError as exc:
        if getattr(exc.orig, "sqlstate", None) != "42P01":
            raise
        # Older databases can still serve local maps before the map migration.
        return []
    return [
        {
            **row.layout,
            "map_id": row.id,
            "name": row.name,
            "version": row.version,
            "updated_at": (
                row.updated_at.astimezone(timezone.utc).isoformat()
                if row.updated_at and row.updated_at.tzinfo is not None
                else (row.updated_at.replace(tzinfo=timezone.utc).isoformat() if row.updated_at else row.layout.get("updated_at"))
            ),
        }
        for row in rows
    ]


async def _cloud_map(repo: MapRepository, map_id: str) -> SavedPhysicalMap | None:
    try:
        return await repo.db.get(SavedPhysicalMap, map_id)
    except ProgrammingError as exc:
        if getattr(exc.orig, "sqlstate", None) != "42P01":
            raise
        return None


def generate_pgm_bytes(width: int, height: int, grid_data: Optional[List[int]] = None) -> bytes:
    """Tạo file PGM binary P5 chuẩn grayscale cho ROS 2 Nav2."""
    header = f"P5\n{width} {height}\n255\n".encode("ascii")
    if not grid_data or len(grid_data) != width * height:
        pixels = bytearray([205] * (width * height))
    else:
        pixels = bytearray(width * height)
        for i, val in enumerate(grid_data):
            if val == 100:
                pixels[i] = 0
            elif val == 0:
                pixels[i] = 254
            else:
                pixels[i] = 205
    return header + bytes(pixels)


def _synthesize_slam_map_files(safe_name: str, yaml_path: str, pgm_path: str, json_path: str) -> None:
    """Generate YAML, PGM, and JSON map artifacts from current LiDAR grid data."""
    map_info = rplidar_service.get_grid_map_data()
    res_val = map_info.get("resolution", 0.05)
    width_val = map_info.get("width", 200)
    height_val = map_info.get("height", 200)
    ox_val = map_info.get("origin_x", -5.0)
    oy_val = map_info.get("origin_y", -5.0)
    grid_data = map_info.get("grid_data", [])

    yaml_text = (
        f"image: {safe_name}.pgm\n"
        "mode: trinary\n"
        f"resolution: {res_val:.4f}\n"
        f"origin: [{ox_val:.3f}, {oy_val:.3f}, 0]\n"
        "negate: 0\n"
        "occupied_thresh: 0.65\n"
        "free_thresh: 0.196\n"
    )
    with open(yaml_path, "w", encoding="utf-8") as f:
        f.write(yaml_text)

    with open(pgm_path, "wb") as f:
        f.write(generate_pgm_bytes(width_val, height_val, grid_data))

    json_data = {
        "name": safe_name,
        "resolution": res_val,
        "width": width_val,
        "height": height_val,
        "origin_x": ox_val,
        "origin_y": oy_val,
        "grid_data": grid_data,
        "saved_at": datetime.now(timezone.utc).isoformat(),
    }
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(json_data, f)


def _build_slam_zip_bytes(
    safe_name: str, yaml_path: str, pgm_path: str, json_path: str | None, image_name: str | None = None,
) -> bytes:
    """Package available SLAM map artifacts and a README into a ZIP archive."""
    zip_buffer = io.BytesIO()
    image_name = image_name or f"{safe_name}.pgm"
    with zipfile.ZipFile(zip_buffer, "w", zipfile.ZIP_DEFLATED) as zf:
        for path, arcname in [
            (yaml_path, f"{safe_name}.yaml"),
            (pgm_path, image_name),
            (json_path, f"{safe_name}.json"),
        ]:
            if path and os.path.exists(path):
                zf.write(path, arcname=arcname)

        readme_content = (
            "HCRobot Concierge - SLAM Map Package\n"
            f"Map Name: {safe_name}\n"
            f"Created At: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}\n\n"
            "Contents:\n"
            f"- {safe_name}.yaml : ROS 2 Nav2 Map Server metadata configuration\n"
            f"- {image_name} : ROS 2 occupancy grid image\n"
            + (f"- {safe_name}.json : Web Canvas / Pi 5 compatible JSON grid format\n" if json_path and os.path.exists(json_path) else "")
            + "\n"
            "Usage in ROS 2 Nav2:\n"
            f"ros2 run nav2_map_server map_server --ros-args -p yaml_filename:={safe_name}.yaml\n"
        )
        zf.writestr("README.txt", readme_content)
    return zip_buffer.getvalue()


@router.post("/save_map", summary="Lưu bản đồ Occupancy Grid hiện tại vào file lưu trữ cố định", dependencies=[Depends(require_admin)])
async def save_current_map(
    map_id: str = "phong_lam_viec",
    name: str = "Bản đồ Phòng Làm Việc",
    floor: str = "Phòng Làm Việc",
):
    """Lưu toàn bộ ma trận 2D Occupancy Grid hiện tại vào bộ nhớ lưu trữ file cố định (không lưu vào CSDL)."""
    if not map_id or _sanitize_map_name(map_id) != map_id or not name.strip():
        raise HTTPException(status_code=422, detail="Tên hoặc mã bản đồ không hợp lệ.")
    async with map_write_lock:
        try:
            await asyncio.to_thread(require_available_local_map_name, map_id, name)
            async with reserve_map_name(map_id, name):
                res = await asyncio.to_thread(
                    rplidar_service.save_map_to_storage, map_id=map_id, name=name, floor=floor, overwrite=False,
                )
        except (MapNameConflict, FileExistsError) as exc:
            raise HTTPException(status_code=409, detail=str(MapNameConflict(name))) from exc
        except (OSError, SQLAlchemyError) as exc:
            raise HTTPException(status_code=503, detail="Chưa kiểm tra được tên bản đồ. Hãy thử lại.") from exc
    if res["status"] != "SUCCESS":
        raise HTTPException(status_code=500, detail="Không ghi được file bản đồ.")
    return {
        "status": "SUCCESS",
        "message": f"Đã lưu bản đồ cố định '{name}' thành công!",
        "map_id": map_id,
        "is_map_locked": rplidar_service.is_map_locked,
        "saved_at": res.get("saved_at"),
    }


@router.get("/download/{map_name}", summary="Tải file bản đồ về máy tính cá nhân (ZIP hoặc từng file .yaml/.pgm/.json)", dependencies=[Depends(require_admin)])
async def download_map_file(map_name: str, format: str = "zip", repo: MapRepository = Depends(get_map_repository)):
    """
    Tải gói bản đồ SLAM trực tiếp về thư mục Downloads của người dùng (chỉ lưu trên máy tính admin, không lưu CSDL).
    Hỗ trợ format: 'zip' (trọn gói .yaml + .pgm + .json), 'yaml', 'pgm', 'json'.
    Nếu file chưa kịp xuất ra đĩa, tự động tổng hợp trực tiếp từ ma trận LiDAR hiện tại.
    """
    safe_name = _sanitize_map_name(map_name, fallback="slam_map")
    robot_maps_dir = get_robot_maps_dir()
    static_maps_dir = get_static_maps_dir()
    os.makedirs(robot_maps_dir, exist_ok=True)
    os.makedirs(static_maps_dir, exist_ok=True)

    yaml_path = os.path.join(robot_maps_dir, f"{safe_name}.yaml")
    pgm_path = os.path.join(robot_maps_dir, f"{safe_name}.pgm")
    json_path = os.path.join(robot_maps_dir, f"{safe_name}.json")
    if not os.path.exists(json_path):
        json_path = os.path.join(static_maps_dir, f"{safe_name}.json")

    if safe_name == map_name and not os.path.isfile(yaml_path):
        if row := await _cloud_map(repo, safe_name):
            try:
                cached_yaml, cached_pgm = await cached_map_files(row, ros2_runtime_service.runtime_dir / "cloud-maps")
            except (MapStorageError, OSError) as exc:
                raise HTTPException(status_code=503, detail="Chưa tải được file bản đồ từ Supabase Storage.") from exc
            if format == "yaml":
                return FileResponse(cached_yaml, filename=f"{safe_name}.yaml", media_type="text/yaml")
            if format == "pgm":
                return FileResponse(cached_pgm, filename=cached_pgm.name, media_type="image/x-portable-graymap")
            if format == "json":
                raise HTTPException(status_code=404, detail="Bản đồ trên Supabase có file YAML và PGM.")
            return Response(
                content=_build_slam_zip_bytes(safe_name, str(cached_yaml), str(cached_pgm), None, cached_pgm.name),
                media_type="application/zip",
                headers={"Content-Disposition": f'attachment; filename="{safe_name}_slam_map.zip"'},
            )

    # Đợi tối đa 0.8s nếu file vừa mới được lưu bởi SLAM Toolbox
    for _ in range(8):
        if os.path.exists(yaml_path) or os.path.exists(json_path):
            break
        await asyncio.sleep(0.1)

    if not os.path.exists(yaml_path) and not os.path.exists(json_path):
        _synthesize_slam_map_files(safe_name, yaml_path, pgm_path, json_path)

    file_responses = {
        "yaml": (yaml_path, f"{safe_name}.yaml", "text/yaml"),
        "pgm": (pgm_path, f"{safe_name}.pgm", "image/x-portable-graymap"),
        "json": (json_path, f"{safe_name}.json", "application/json"),
    }
    if format in file_responses:
        path, filename, media_type = file_responses[format]
        return FileResponse(path=path, filename=filename, media_type=media_type)

    return Response(
        content=_build_slam_zip_bytes(safe_name, yaml_path, pgm_path, json_path),
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}_slam_map.zip"'},
    )


@router.post("/load_map", summary="Nạp lại bản đồ cố định đã lưu từ CSDL/file", dependencies=[Depends(require_admin)])
async def load_saved_map(map_id: str = "phong_lam_viec", lock: bool = True):
    """Tải lại bản đồ 2D cố định đã lưu từ trước vào bộ nhớ hệ thống."""
    if not rplidar_service.load_map_from_storage(map_id=map_id, lock=lock):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Không tìm thấy bản đồ '{map_id}'")
    return {
        "status": "SUCCESS",
        "message": f"Đã tải thành công bản đồ cố định '{map_id}'!",
        "map_id": map_id,
        "is_map_locked": rplidar_service.is_map_locked,
    }


@router.get("/list_saved_maps", summary="Lấy danh sách bản đồ đã lưu trên máy và Supabase", dependencies=[Depends(require_admin)])
async def list_saved_maps(repo: MapRepository = Depends(get_map_repository)):
    maps: list[dict[str, Any]] = []
    seen = set()
    robot_maps_dir = get_robot_maps_dir()
    for folder in dict.fromkeys((robot_maps_dir, get_static_maps_dir())):
        if not os.path.isdir(folder):
            continue
        for f in os.listdir(folder):
            if not f.endswith(".yaml") or f.startswith("pending_"):
                continue
            mname = f[:-5]
            name_key = os.path.normcase(mname)
            if name_key in seen:
                continue
            seen.add(name_key)
            mtime = os.path.getmtime(os.path.join(folder, f))
            maps.append({
                "map_id": mname,
                "name": mname,
                "floor": "Sảnh Tầng 1",
                "width": 200,
                "height": 200,
                "resolution": 0.05,
                "created_at": datetime.fromtimestamp(mtime, tz=timezone.utc).isoformat(),
                "can_publish": folder == robot_maps_dir,
            })

    if os.path.exists(MAPS_DIR):
        for f in os.listdir(MAPS_DIR):
            if not f.endswith(".json") or f.startswith("pending_"):
                continue
            mid = f[:-5]
            name_key = os.path.normcase(mid)
            if name_key in seen:
                continue
            seen.add(name_key)
            try:
                with open(os.path.join(MAPS_DIR, f), "r", encoding="utf-8") as fp:
                    meta = json.load(fp)
                maps.append({
                    "map_id": meta.get("map_id", mid),
                    "name": meta.get("name", mid),
                    "floor": meta.get("floor", "Sảnh Tầng 1"),
                    "width": meta.get("width", 200),
                    "height": meta.get("height", 200),
                    "resolution": meta.get("resolution", 0.05),
                    "created_at": meta.get("saved_at", ""),
                })
            except Exception:
                maps.append({"map_id": mid, "name": mid, "floor": "Sảnh Tầng 1"})

    cloud_by_key = {item["map_id"].casefold(): item for item in await _cloud_layouts(repo)}
    local_ids = {str(item["map_id"]).casefold() for item in maps}
    for item in maps:
        cloud = cloud_by_key.pop(str(item["map_id"]).casefold(), None)
        item["has_local"] = True
        item["has_cloud"] = cloud is not None
        item["storage_scope"] = "BOTH" if cloud is not None else "LOCAL"
        if cloud is not None:
            item["cloud_version"] = cloud["version"]
    maps.extend(
        {
            **item,
            "source": "CLOUD",
            "cloud_version": item["version"],
            "has_local": False,
            "has_cloud": True,
            "storage_scope": "CLOUD",
            "created_at": item.get("updated_at"),
        }
        for item in cloud_by_key.values() if item["map_id"].casefold() not in local_ids
    )
    return {
        "status": "SUCCESS",
        "maps": maps,
        "active_map_id": rplidar_service.saved_map_id,
        "is_map_locked": rplidar_service.is_map_locked,
    }


def _read_map_layout(yaml_path: str) -> Optional[dict]:
    """Đọc thông số map Nav2 (.yaml + .pgm) để Web vẽ đúng tỉ lệ và gốc tọa độ."""
    try:
        with open(yaml_path, "r", encoding="utf-8") as f:
            meta = yaml.safe_load(f) or {}
        pgm_path = os.path.join(os.path.dirname(yaml_path), str(meta.get("image", "")))
        if not os.path.isfile(pgm_path):
            return None
        stats = Ros2RuntimeService._read_pgm_stats(Path(pgm_path))
        resolution = float(meta.get("resolution", 0.05))
        origin = meta.get("origin") or [0.0, 0.0, 0.0]
        origin_yaw = float(origin[2]) if len(origin) > 2 else 0.0
        free_thresh = float(meta.get("free_thresh", 0.196))
        occupied_thresh = float(meta.get("occupied_thresh", 0.65))
    except Exception as exc:
        logger.warning("Bỏ qua map lỗi %s: %s", yaml_path, exc)
        return None

    name = os.path.splitext(os.path.basename(yaml_path))[0]
    return {
        "map_id": name,
        "name": name,
        "width": stats["width"],
        "height": stats["height"],
        "resolution": resolution,
        "origin_x": float(origin[0]),
        "origin_y": float(origin[1]),
        "origin_yaw": origin_yaw,
        "free_thresh": free_thresh,
        "occupied_thresh": occupied_thresh,
        "negate": bool(meta.get("negate", 0)),
        "width_m": round(stats["width"] * resolution, 3),
        "height_m": round(stats["height"] * resolution, 3),
        "image_file": os.path.basename(pgm_path),
        "updated_at": datetime.fromtimestamp(os.path.getmtime(yaml_path), tz=timezone.utc).isoformat(),
    }


def _merge_layout_sources(local_layouts: list[dict], cloud_layouts: list[dict], prefer_cloud: bool) -> list[dict]:
    """Attach has_local/has_cloud/storage_scope using case-insensitive map_id matching."""
    local_ids = {entry["map_id"].casefold() for entry in local_layouts}
    cloud_by_key = {entry["map_id"].casefold(): entry for entry in cloud_layouts}
    if prefer_cloud:
        merged = [
            {**entry, "has_local": True, "has_cloud": False, "storage_scope": "LOCAL"}
            for entry in local_layouts if entry["map_id"].casefold() not in cloud_by_key
        ]
        merged.extend(
            {
                **entry,
                "has_local": (in_local := entry["map_id"].casefold() in local_ids),
                "has_cloud": True,
                "storage_scope": "BOTH" if in_local else "CLOUD",
            }
            for entry in cloud_layouts
        )
        return merged

    merged = []
    for entry in local_layouts:
        row = cloud_by_key.pop(entry["map_id"].casefold(), None)
        if row is not None:
            merged.append({
                **entry,
                "version": row["version"],
                "updated_at": row.get("updated_at") or entry.get("updated_at"),
                "has_local": True,
                "has_cloud": True,
                "storage_scope": "BOTH",
            })
        else:
            merged.append({**entry, "has_local": True, "has_cloud": False, "storage_scope": "LOCAL"})
    merged.extend(
        {**entry, "has_local": False, "has_cloud": True, "storage_scope": "CLOUD"}
        for entry in cloud_by_key.values() if entry["map_id"].casefold() not in local_ids
    )
    return merged


@router.get("/layouts", summary="Danh sách map SLAM (.yaml + .pgm) để chọn trong Khu vực của robot", dependencies=[Depends(require_admin)])
async def list_map_layouts(repo: MapRepository = Depends(get_map_repository)):
    maps_dir = get_robot_maps_dir()
    layouts = []
    if os.path.isdir(maps_dir):
        for f in sorted(os.listdir(maps_dir)):
            # Bỏ file tạm của lần lưu đang dở (pending_<ten>_<timestamp>).
            if f.endswith(".yaml") and not f.startswith("pending_"):
                info = await asyncio.to_thread(_read_map_layout, os.path.join(maps_dir, f))
                if info:
                    layouts.append(info)
    cloud = await _cloud_layouts(repo)
    layouts = _merge_layout_sources(layouts, cloud, prefer_cloud=bool(settings.SUPABASE_STORAGE_KEY))
    layouts.sort(
        key=lambda entry: (
            -_layout_sort_timestamp(entry),
            (entry.get("name") or entry.get("map_id") or "").casefold(),
        )
    )
    default_map_id = get_default_physical_map_id()
    matched_default = next(
        (entry["map_id"] for entry in layouts if entry["map_id"].casefold() == default_map_id.casefold()),
        None,
    )
    effective_default_id = matched_default or default_map_id
    for entry in layouts:
        entry["is_default"] = entry["map_id"].casefold() == effective_default_id.casefold()
    return {"status": "SUCCESS", "default_map_id": effective_default_id, "maps": layouts}


@router.put("/default", summary="Đặt bản đồ mặc định của hệ thống", dependencies=[Depends(require_admin)])
async def update_default_physical_map(
    body: SetDefaultMapRequest,
    repo: MapRepository = Depends(get_map_repository),
):
    requested = (body.map_id or "").strip()
    safe_name = _sanitize_map_name(requested)
    if not safe_name or safe_name != requested or safe_name.startswith("pending_"):
        raise HTTPException(status_code=400, detail="Tên bản đồ không hợp lệ.")

    # Resolve canonical map_id from local maps or cloud maps
    canonical_id: Optional[str] = None
    maps_dir = get_robot_maps_dir()
    if os.path.isdir(maps_dir):
        for fname in os.listdir(maps_dir):
            if fname.endswith(".yaml") and not fname.startswith("pending_"):
                stem = os.path.splitext(fname)[0]
                if stem.casefold() == safe_name.casefold():
                    canonical_id = stem
                    break
    if canonical_id is None:
        cloud_entries = await _cloud_layouts(repo)
        match = next(
            (e["map_id"] for e in cloud_entries if e["map_id"].casefold() == safe_name.casefold()),
            None,
        )
        canonical_id = match

    if canonical_id is None:
        raise HTTPException(status_code=404, detail=f"Không tìm thấy bản đồ '{requested}'.")

    saved_id = set_default_physical_map_id(canonical_id)
    return {"status": "SUCCESS", "default_map_id": saved_id}


@router.get("/layouts/{map_name}/image", summary="Ảnh PGM của map SLAM (hàng 0 là đỉnh ảnh)", dependencies=[Depends(require_admin)])
async def get_map_layout_image(map_name: str, repo: MapRepository = Depends(get_map_repository)):
    safe_name = _sanitize_map_name(map_name)
    yaml_path = os.path.join(get_robot_maps_dir(), f"{safe_name}.yaml")
    if safe_name == map_name and (settings.SUPABASE_STORAGE_KEY or not os.path.isfile(yaml_path)):
        if row := await _cloud_map(repo, map_name):
            if not settings.SUPABASE_STORAGE_KEY:
                raise HTTPException(status_code=503, detail="Backend chưa cấu hình SUPABASE_STORAGE_KEY để đọc ảnh bản đồ.")
            try:
                _, image = await cached_map_files(row, ros2_runtime_service.runtime_dir / "cloud-maps")
            except (MapStorageError, OSError) as exc:
                raise HTTPException(status_code=503, detail="Chưa đọc được ảnh bản đồ đã lưu trên cloud.") from exc
            return FileResponse(path=image, media_type="image/x-portable-graymap")
    info = await asyncio.to_thread(_read_map_layout, yaml_path) if safe_name and os.path.isfile(yaml_path) else None
    if not info:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Không tìm thấy map '{map_name}'")
    return FileResponse(
        path=os.path.join(get_robot_maps_dir(), info["image_file"]),
        media_type="image/x-portable-graymap",
    )


def _image_used_by_another_map(path: Path, map_name: str) -> bool:
    name_key = map_name.casefold()
    for sibling in path.parent.glob("*.yaml"):
        if sibling.stem.casefold() == name_key:
            continue
        try:
            metadata = yaml.safe_load(sibling.read_text(encoding="utf-8"))
            if isinstance(metadata, dict) and metadata.get("image"):
                if (sibling.parent / str(metadata["image"])).samefile(path):
                    return True
        except (OSError, yaml.YAMLError, UnicodeError):
            continue
    return False


@router.delete("/saved/{map_name}", summary="Xóa bản đồ trên máy và tùy chọn xóa bản đã đồng bộ trên Supabase", dependencies=[Depends(require_admin)])
async def delete_saved_map(
    map_name: str, include_cloud: bool = False, cloud_version: Annotated[int | None, Query(ge=1)] = None,
):
    async with map_write_lock:
        return await _delete_saved_map(map_name, include_cloud, cloud_version)


async def _delete_saved_map(map_name: str, include_cloud: bool, cloud_version: int | None):
    safe_name = _sanitize_map_name(map_name)
    if not safe_name or safe_name != map_name or safe_name.startswith("pending_"):
        raise HTTPException(status_code=400, detail="Tên bản đồ không hợp lệ")
    name_key = os.path.normcase(safe_name)
    if safe_name.casefold() == get_default_physical_map_id().casefold():
        raise HTTPException(
            status_code=409,
            detail="Đây là bản đồ mặc định của hệ thống. Hãy chọn bản đồ mặc định khác trước khi xóa.",
        )

    runtime = await asyncio.to_thread(ros2_runtime_service.get_status, refresh_map=True)
    active_map = os.path.normcase(runtime.get("active_map") or "")
    in_use_by_ros = active_map == name_key and (
        runtime["mode"] in ("NAVIGATION", "EXPLORING") or runtime["status"] == "STARTING"
    )
    in_use_by_lidar = rplidar_service.is_map_locked and os.path.normcase(rplidar_service.saved_map_id or "") == name_key
    if in_use_by_ros or in_use_by_lidar:
        raise HTTPException(status_code=409, detail="Bản đồ đang được sử dụng. Hãy chuyển sang bản đồ khác trước khi xóa.")
    if runtime["mode"] == "NAVIGATION" and not active_map:
        raise HTTPException(status_code=409, detail="Chưa xác định được bản đồ Nav2 đang sử dụng. Vui lòng thử lại.")

    cloud_deleted = False
    if include_cloud:
        try:
            cloud_deleted = await delete_published_map(safe_name, cloud_version)
        except MapVersionConflict as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except MapStorageError as exc:
            raise HTTPException(status_code=502, detail=f"Chưa xóa được bản đồ trên Supabase. {exc}") from exc
        except SQLAlchemyError as exc:
            logger.warning("Cloud map %s could not be deleted (%s)", safe_name, type(exc).__name__)
            raise HTTPException(status_code=503, detail="Chưa xác nhận được trạng thái xóa trên Supabase. Hãy thử lại.") from exc

    robot_maps = Path(get_robot_maps_dir())
    folders = {robot_maps, Path(get_static_maps_dir()), Path(MAPS_DIR), robot_maps / "keepout", robot_maps / "speed"}
    filenames = {f"{safe_name}{ext}".casefold() for ext in (".pgm", ".json", ".yaml")}
    # Keep list entries available for a retry if an image cannot be removed.
    paths = sorted(
        (path for folder in folders if folder.is_dir() for path in folder.iterdir() if path.name.casefold() in filenames),
        key=lambda path: (path.suffix != ".pgm", path.suffix),
    )
    deleted = False
    for path in paths:
        if path.suffix == ".pgm" and _image_used_by_another_map(path, safe_name):
            continue
        try:
            path.unlink()
            deleted = True
        except FileNotFoundError:
            continue
        except OSError as exc:
            logger.exception("Không thể xóa file bản đồ %s", path)
            message = f"Không thể xóa hết file trên máy của bản đồ '{safe_name}'."
            if cloud_deleted:
                message = f"Đã xóa trên Supabase. {message}"
            raise HTTPException(status_code=500, detail=message) from exc
    location = " trên Supabase" if cloud_deleted else ""
    return {
        "status": "SUCCESS",
        "message": f"Đã xóa bản đồ '{safe_name}'{location}",
        "deleted": deleted or cloud_deleted,
        "local_deleted": deleted,
        "cloud_deleted": cloud_deleted,
    }
