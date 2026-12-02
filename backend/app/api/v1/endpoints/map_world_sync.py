"""Default operational zones for the simulator lobby."""

import json
from pathlib import Path
from typing import List

from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from app.models.map import Endpoint, SimulatorLayoutSeed, Zone
from app.repositories import MapRepository
from app.repositories.map_repository import SIMULATOR_MAP_ID


NEW_LOBBY_MAP_ID = "simulator-lobby-v2"
NEW_LOBBY_DEFAULTS = json.loads(
    (Path(__file__).parent / "data" / "simulator_lobby_v2.json").read_text(encoding="utf-8")
)


async def ensure_new_lobby_layout(repo: MapRepository) -> None:
    """Initialize this map once, without overwriting edits or recreating deleted objects."""
    db = repo.db
    insert = sqlite_insert if db.get_bind().dialect.name == "sqlite" else postgres_insert
    seeded = await db.execute(
        insert(SimulatorLayoutSeed).values(map_id=NEW_LOBBY_MAP_ID)
        .on_conflict_do_nothing().returning(SimulatorLayoutSeed.map_id)
    )
    if seeded.scalar_one_or_none() is None:
        return
    for model, rows in ((Endpoint, NEW_LOBBY_DEFAULTS["waypoints"]), (Zone, NEW_LOBBY_DEFAULTS["zones"])):
        await db.execute(
            insert(model).values([{**row, "map_id": NEW_LOBBY_MAP_ID} for row in rows]).on_conflict_do_nothing()
        )
    await db.commit()


DEFAULT_ZONES: List[dict] = [
    {
        "id": "zone-keepout-staff",
        "name": "Khu Vực Quầy Lễ Tân Nội Bộ (Cấm Vào)",
        "type": "KEEP_OUT",
        "x": 11.44,
        "y": 6.4,
        "width": 2.80,
        "height": 3.60,
        "speed_limit": 0.0,
        "floor": "Sảnh Tầng 1",
        "description": "Khu vực quầy lễ tân nội bộ, robot tuyệt đối không đi vào.",
    },
    {
        "id": "zone-speed-frontdesk",
        "name": "Khu Vực Quầy Tiếp Tân (Giới Hạn Tốc Độ)",
        "type": "SPEED_ZONE",
        "x": 11.44,
        "y": 2.8,
        "width": 4.80,
        "height": 2.40,
        "speed_limit": 0.20,
        "floor": "Sảnh Tầng 1",
        "description": "Khu vực đón tiếp đông khách, tự động giới hạn tốc độ tối đa 0.20 m/s.",
    },
    {
        "id": "zone-nostop-doorway",
        "name": "Cửa Thông Sảnh Chính (Cấm Dừng)",
        "type": "NO_STOP",
        "x": 12.84,
        "y": 9.8,
        "width": 2.40,
        "height": 2.80,
        "speed_limit": 0.30,
        "floor": "Sảnh Tầng 1",
        "description": "Nút thắt lưu thông chính giữa 2 gian sảnh, robot chỉ được phép đi qua, cấm dừng đỗ.",
    },
]


async def ensure_default_zones(repo: MapRepository) -> None:
    """Seed missing default operational zones into the database."""
    if not DEFAULT_ZONES:
        return
    existing_ids = {z.id for z in await repo.list_zones()}
    for z in DEFAULT_ZONES:
        if z["id"] in existing_ids:
            continue
        await repo.save_or_update_zone(
            id=z["id"],
            name=z["name"],
            type=z["type"],
            x=z["x"],
            y=z["y"],
            width=z["width"],
            height=z["height"],
            speed_limit=z.get("speed_limit", 0.2),
            floor=z.get("floor", "Sảnh Tầng 1"),
            description=z.get("description", ""),
            map_id=SIMULATOR_MAP_ID,
        )
