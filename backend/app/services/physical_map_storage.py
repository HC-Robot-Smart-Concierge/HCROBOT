"""Private Storage for published SLAM maps and a verified local copy for Nav2."""

import asyncio
from hashlib import sha256
from os import link
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from urllib.parse import quote, urlsplit

import httpx
from sqlalchemy.engine import make_url

from app.core.config import settings
from app.models.map import SavedPhysicalMap

BUCKET = "robot-maps"


class MapStorageError(RuntimeError):
    pass


def storage_client() -> httpx.AsyncClient:
    key = (settings.SUPABASE_STORAGE_KEY or "").strip()
    if not key:
        raise MapStorageError("Chưa cấu hình SUPABASE_STORAGE_KEY.")
    db = make_url(settings.async_database_url)
    project = re.fullmatch(r"postgres\.([a-z0-9]+)", db.username or "")
    if not project:
        project = re.fullmatch(r"db\.([a-z0-9]+)\.supabase\.co", db.host or "")
    inferred_url = f"https://{project[1]}.supabase.co" if project else None
    url = (settings.SUPABASE_URL or inferred_url or "").rstrip("/")
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.path or parsed.query or parsed.fragment:
        raise MapStorageError("Thiếu hoặc sai SUPABASE_URL.")
    if inferred_url and url != inferred_url:
        raise MapStorageError("Project Storage và project database khác nhau.")
    headers = {"apikey": key}
    if key.startswith("eyJ"):
        headers["Authorization"] = f"Bearer {key}"
    return httpx.AsyncClient(base_url=f"{url}/storage/v1/", headers=headers, timeout=15)


async def storage_request(client, method, path, **kwargs):
    try:
        response = await client.request(method, path, **kwargs)
    except httpx.RequestError as exc:
        raise MapStorageError("Không kết nối được Supabase Storage.") from exc
    if not response.is_success:
        raise MapStorageError(f"Supabase Storage trả HTTP {response.status_code}.")
    return response


def object_path(prefix: str, extension: str) -> str:
    return f"object/{BUCKET}/{quote(prefix, safe='/')}map.{extension}"


def cache_file(path: Path, data: bytes, *, replace: bool = True) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    staged_path = None
    try:
        with NamedTemporaryFile(dir=path.parent, delete=False) as staging:
            staged_path = Path(staging.name)
            staging.write(data)
        if replace:
            staged_path.replace(path)
        else:
            link(staged_path, path)
    finally:
        if staged_path is not None:
            staged_path.unlink(missing_ok=True)


def file_matches(path: Path, digest: str) -> bool:
    try:
        return sha256(path.read_bytes()).hexdigest() == digest
    except FileNotFoundError:
        return False


async def cached_map_files(row: SavedPhysicalMap, cache_dir: Path) -> tuple[Path, Path]:
    # Files for distinct versions never share a cache directory.
    cache_dir = cache_dir / sha256(row.storage_path.encode()).hexdigest()
    image = row.layout["image_file"]
    if "/" in image or "\\" in image or not image.endswith(".pgm"):
        raise MapStorageError("Tên ảnh bản đồ trên cloud không hợp lệ.")
    yaml_path, pgm_path = cache_dir / "map.yaml", cache_dir / image
    files = [
        (extension, path, digest)
        for extension, path, digest in (
            ("pgm", pgm_path, row.pgm_sha256), ("yaml", yaml_path, row.yaml_sha256),
        )
        if not await asyncio.to_thread(file_matches, path, digest)
    ]
    if files:
        async with storage_client() as client:
            for extension, path, digest in files:
                response = await storage_request(client, "GET", object_path(row.storage_path, extension))
                if sha256(response.content).hexdigest() != digest:
                    raise MapStorageError("File bản đồ trên cloud sai checksum.")
                await asyncio.to_thread(cache_file, path, response.content)
    return yaml_path, pgm_path


def install_map_for_navigation(row: SavedPhysicalMap, files: tuple[Path, Path], maps_dir: Path) -> None:
    yaml_file, pgm_file = files
    targets = (
        (pgm_file, maps_dir / pgm_file.name, row.pgm_sha256),
        (yaml_file, maps_dir / f"{row.id}.yaml", row.yaml_sha256),
    )
    for _, target, digest in targets:
        if target.exists() and not file_matches(target, digest):
            raise MapStorageError(f"Bản đồ local '{row.id}' khác bản cloud. Cần đối chiếu trước khi chạy Nav2.")
    for source, target, digest in targets:
        if not file_matches(target, digest):
            try:
                cache_file(target, source.read_bytes(), replace=False)
            except FileExistsError as exc:
                if not file_matches(target, digest):
                    raise MapStorageError(f"Bản đồ local '{row.id}' vừa thay đổi khi đang tải.") from exc
