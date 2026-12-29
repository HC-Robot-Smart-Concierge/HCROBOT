"""Private Storage for published SLAM maps and a verified local copy for Nav2."""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from hashlib import sha256
from os import link
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from urllib.parse import quote, urlsplit

import httpx
import yaml
from sqlalchemy import func, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import AsyncSessionLocal
from app.models.map import SavedPhysicalMap
from app.names import normalized_name

BUCKET = "robot-maps"
map_write_lock = asyncio.Lock()


class MapStorageError(RuntimeError):
    pass


class MapVersionConflict(MapStorageError):
    pass


class MapNameConflict(MapStorageError):
    def __init__(self, name: str):
        super().__init__(f"Tên bản đồ '{name}' đã tồn tại. Hãy chọn tên khác.")


async def lock_map_names(session: AsyncSession, *names: str) -> None:
    for key in sorted({normalized_name(name) for name in names}):
        await session.execute(text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": f"physical_map:{key}"})


async def require_available_cloud_map_name(session: AsyncSession, map_id: str, name: str) -> None:
    name_keys = {normalized_name(map_id), normalized_name(name)}
    maps = await session.execute(select(SavedPhysicalMap.id, SavedPhysicalMap.name))
    for saved_id, saved_name in maps:
        if name_keys.intersection((normalized_name(saved_id), normalized_name(saved_name))):
            raise MapNameConflict(name)


@asynccontextmanager
async def reserve_map_name(map_id: str, name: str) -> AsyncIterator[AsyncSession | None]:
    if not settings.SUPABASE_STORAGE_KEY:
        yield None
        return
    async with AsyncSessionLocal.begin() as session:
        await lock_map_names(session, map_id, name)
        await require_available_cloud_map_name(session, map_id, name)
        yield session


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


def map_storage_prefix(map_id: str, version: int, yaml_digest: str, pgm_digest: str) -> str:
    storage_id = map_id if map_id.isascii() else f"unicode-{map_id.encode().hex()}"
    digest = sha256((yaml_digest + pgm_digest).encode()).hexdigest()
    return f"{storage_id}/v{version}-{digest[:16]}/"


async def ensure_bucket(client: httpx.AsyncClient) -> None:
    response = await storage_request(client, "GET", "bucket")
    bucket = next((entry for entry in response.json() if entry["id"] == BUCKET), None)
    if bucket is None:
        await storage_request(client, "POST", "bucket", json={"id": BUCKET, "name": BUCKET, "public": False})
        response = await storage_request(client, "GET", f"bucket/{BUCKET}")
        bucket = response.json()
    if bucket.get("public") is not False:
        raise MapStorageError(f"Bucket {BUCKET} phải là bucket riêng tư.")


def _read_publish_files(yaml_path: Path, image: str) -> tuple[bytes, bytes]:
    pgm_path = yaml_path.with_name(image)
    if pgm_path.suffix.lower() != ".pgm" or pgm_path.resolve().parent != yaml_path.parent.resolve():
        raise MapStorageError(f"Ảnh PGM của {yaml_path.stem} phải nằm cạnh YAML.")
    pgm, yaml_data = pgm_path.read_bytes(), yaml_path.read_bytes()
    if (yaml.safe_load(yaml_data) or {}).get("image") != image:
        raise MapStorageError(f"YAML của {yaml_path.stem} phải tham chiếu tên file PGM cùng thư mục.")
    return pgm, yaml_data


async def publish_map(client: httpx.AsyncClient, yaml_path: Path, layout: dict, session: AsyncSession) -> int:
    pgm, yaml_data = await asyncio.to_thread(_read_publish_files, yaml_path, layout["image_file"])
    yaml_digest, pgm_digest = sha256(yaml_data).hexdigest(), sha256(pgm).hexdigest()
    local_id = yaml_path.stem
    await lock_map_names(session, local_id, layout["name"])
    saved = await session.get(SavedPhysicalMap, local_id)
    if saved and (saved.yaml_sha256, saved.pgm_sha256) != (yaml_digest, pgm_digest):
        raise MapNameConflict(layout["name"])
    if saved is None:
        await require_available_cloud_map_name(session, local_id, layout["name"])

    await ensure_bucket(client)
    version = saved.version if saved else 1
    prefix = saved.storage_path if saved else map_storage_prefix(local_id, version, yaml_digest, pgm_digest)
    for extension, data in (("pgm", pgm), ("yaml", yaml_data)):
        path = object_path(prefix, extension)
        if saved is None:
            await storage_request(
                client, "POST", path, content=data,
                headers={"Content-Type": "application/octet-stream", "x-upsert": "true"},
            )
        response = await storage_request(client, "GET", path)
        if response.content != data:
            raise MapStorageError(f"Nội dung lưu trên Storage không khớp: {local_id}.{extension}.")
    if saved is None:
        session.add(SavedPhysicalMap(
            id=local_id, name=layout["name"], version=version, storage_path=prefix,
            yaml_sha256=yaml_digest, pgm_sha256=pgm_digest, layout=layout, updated_at=datetime.now(timezone.utc),
        ))
    return version


async def _find_published_map(session: AsyncSession, map_id: str) -> SavedPhysicalMap | None:
    row = await session.get(SavedPhysicalMap, map_id)
    if row is not None:
        return row
    matches = (
        await session.scalars(
            select(SavedPhysicalMap).where(func.lower(SavedPhysicalMap.id) == map_id.lower())
        )
    ).all()
    if len(matches) == 1:
        await lock_map_names(session, matches[0].id)
        return matches[0]
    return None


async def delete_published_map(map_id: str, expected_version: int | None = None) -> bool:
    async with AsyncSessionLocal.begin() as session:
        await lock_map_names(session, map_id)
        row = await _find_published_map(session, map_id)
        if row is None:
            return False
        if expected_version is not None and row.version != expected_version:
            raise MapVersionConflict("Bản đồ trên Supabase vừa được cập nhật. Làm mới danh sách trước khi xóa.")

        prefix = map_storage_prefix(row.id, row.version, row.yaml_sha256, row.pgm_sha256)
        if row.storage_path != prefix:
            raise MapStorageError("Đường dẫn file trên Supabase không khớp với bản đồ đã lưu.")
        names = ("map.yaml", "map.pgm")
        async with storage_client() as client:
            await storage_request(client, "DELETE", f"object/{BUCKET}", json={"prefixes": [prefix + name for name in names]})
            response = await storage_request(client, "POST", f"object/list/{BUCKET}", json={"prefix": prefix.rstrip("/")})
            if any(item["name"] in names for item in response.json()):
                raise MapStorageError("Supabase Storage vẫn còn file của phiên bản bản đồ này. Hãy thử lại.")
        await session.delete(row)
        return True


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


async def resolve_map_yaml(map_id: str, db, maps_dir: Path, runtime_dir: Path) -> Path:
    """Return the local map YAML if present, else the verified cloud-map cache YAML."""
    local_yaml = maps_dir / f"{map_id}.yaml"
    if local_yaml.is_file():
        return local_yaml
    if db is not None and hasattr(db, "get"):
        try:
            row = await db.get(SavedPhysicalMap, map_id)
        except OperationalError as exc:
            if "physical_maps" not in str(exc):
                raise
            row = None
        if row is not None:
            yaml_path, _ = await cached_map_files(row, runtime_dir / "cloud-maps")
            return yaml_path
    return local_yaml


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
