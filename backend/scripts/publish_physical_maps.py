"""Publish the local SLAM assets to the private Supabase bucket."""

import argparse
import asyncio
from pathlib import Path
import sys

from app.api.v1.endpoints.map_files import _read_map_layout, get_robot_maps_dir
from app.core.database import engine
from app.services.physical_map_storage import MapStorageError, ensure_bucket, publish_map, storage_client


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
            layout = _read_map_layout(str(path))
            if not layout:
                raise MapStorageError(f"Cặp file YAML/PGM không hợp lệ: {path.stem}.")
            version = await publish_map(client, path, layout)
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
