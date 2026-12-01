"""Default operational zones for the simulator lobby."""

from typing import List

from app.repositories import MapRepository
from app.repositories.map_repository import SIMULATOR_MAP_ID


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
