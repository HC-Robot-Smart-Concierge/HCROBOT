"""Publish the local SLAM assets to the private Supabase bucket."""

import argparse
import asyncio
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
import sys

from sqlalchemy import text
import yaml

from app.api.v1.endpoints.map_files import _read_map_layout, get_robot_maps_dir
from app.core.database import AsyncSessionLocal, engine
from app.models.map import SavedPhysicalMap
from app.services.physical_map_storage import BUCKET, MapStorageError, object_path, storage_client, storage_request


async def ensure_bucket(client) -> None:
    response = await storage_request(client, "GET", "bucket")
    bucket = next((entry for entry in response.json() if entry["id"] == BUCKET), None)
    if bucket is None:
        await storage_request(client, "POST", "bucket", json={"id": BUCKET, "name": BUCKET, "public": False})
        response = await storage_request(client, "GET", f"bucket/{BUCKET}")
        bucket = response.json()
    if bucket.get("public") is not False:
        raise MapStorageError(f"Bucket {BUCKET} phải là bucket riêng tư.")


async def publish(client, yaml_path: Path) -> int:
    layout = _read_map_layout(str(yaml_path))
    if not layout:
        raise MapStorageError(f"Cặp file YAML/PGM không hợp lệ: {yaml_path.stem}.")
    image = layout["image_file"]
    pgm_path = yaml_path.with_name(image)
    if pgm_path.suffix.lower() != ".pgm" or pgm_path.resolve().parent != yaml_path.parent.resolve():
        raise MapStorageError(f"Ảnh PGM của {yaml_path.stem} phải nằm cạnh YAML.")
    pgm, yaml_data = pgm_path.read_bytes(), yaml_path.read_bytes()
    if (yaml.safe_load(yaml_data) or {}).get("image") != image:
        raise MapStorageError(f"YAML của {yaml_path.stem} phải tham chiếu tên file PGM cùng thư mục.")
    yaml_digest, pgm_digest = sha256(yaml_data).hexdigest(), sha256(pgm).hexdigest()
    local_id = yaml_path.stem
    storage_id = local_id if local_id.isascii() else f"unicode-{local_id.encode().hex()}"
    async with AsyncSessionLocal.begin() as session:
        await session.execute(text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": f"physical_map:{local_id}"})
        saved = await session.get(SavedPhysicalMap, local_id)
        unchanged = saved and (saved.yaml_sha256, saved.pgm_sha256) == (yaml_digest, pgm_digest)
        version = saved.version if unchanged else (saved.version + 1 if saved else 1)
        digest = sha256((yaml_digest + pgm_digest).encode()).hexdigest()
        prefix = saved.storage_path if unchanged else f"{storage_id}/v{version}-{digest[:16]}/"
        for extension, data in (("pgm", pgm), ("yaml", yaml_data)):
            path = object_path(prefix, extension)
            if not unchanged:
                await storage_request(
                    client, "POST", path, content=data,
                    headers={"Content-Type": "application/octet-stream", "x-upsert": "true"},
                )
            response = await storage_request(client, "GET", path)
            if response.content != data:
                raise MapStorageError(f"Nội dung lưu trên Storage không khớp: {local_id}.{extension}.")
        if not unchanged:
            if saved is None:
                saved = SavedPhysicalMap(id=local_id)
                session.add(saved)
            saved.name = layout["name"]
            saved.version = version
            saved.storage_path = prefix
            saved.yaml_sha256 = yaml_digest
            saved.pgm_sha256 = pgm_digest
            saved.layout = layout
            saved.updated_at = datetime.now(timezone.utc)
        return version


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("map_ids", nargs="*", help="Local map IDs. Omit to publish all maps.")
    parser.add_argument("--dry-run", action="store_true", help="List local YAML/PGM pairs without using Storage.")
    args = parser.parse_args()
    maps_dir = Path(get_robot_maps_dir())
    paths = [path for path in sorted(maps_dir.glob("*.yaml")) if not path.stem.startswith("pending_")]
    if args.map_ids:
        paths = [path for path in paths if path.stem in args.map_ids]
        missing = set(args.map_ids) - {path.stem for path in paths}
        if missing:
            raise MapStorageError(f"Không tìm thấy map: {', '.join(sorted(missing))}.")
    if args.dry_run:
        for path in paths:
            if not _read_map_layout(str(path)):
                raise MapStorageError(f"Cặp file YAML/PGM không hợp lệ: {path.stem}.")
            print(path.stem)
        print(f"{len(paths)} bản đồ.")
        return
    async with storage_client() as client:
        await ensure_bucket(client)
        for path in paths:
            version = await publish(client, path)
            print(f"{path.stem}: v{version} đã kiểm tra trên Storage", flush=True)
    print(f"{len(paths)} bản đồ.")


async def run() -> None:
    try:
        await main()
    finally:
        await engine.dispose()


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    try:
        asyncio.run(run())
    except MapStorageError as exc:
        raise SystemExit(str(exc)) from None
