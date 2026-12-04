from typing import Optional, List, Sequence, Dict, Any
from uuid import NAMESPACE_URL, uuid5
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import and_, or_, select

from app.models.workflow import RobotWaypoint, RobotZone
from app.repositories.base import BaseRepository

# Điểm mốc / vùng tạo trước khi có ô chọn map không mang map_id (NULL) hoặc mang
# ID map cũ của CSDL; chúng thuộc về map SLAM gốc layout2.
LEGACY_MAP_ID = "layout2"
LEGACY_MAP_ALIASES = ("MAP-01", "MAP-LOBBY-01")
SIMULATOR_MAP_ID = "simulator-lobby"
SIMULATOR_LANDMARK_IDS = (
    "ROBOT_STANDBY", "CHARGER_STATION", "MAIN_ENTRANCE", "FRONT_DESK",
    "STAFF_ONLY", "ELEVATOR", "RESTROOMS", "STAIRS", "LOBBY_LOUNGE",
)
SIMULATOR_DEFAULT_ZONE_IDS = ("zone-keepout-staff", "zone-speed-frontdesk", "zone-nostop-doorway")


def room_waypoint_id(zone_id: str) -> str:
    return f"room-{uuid5(NAMESPACE_URL, f'hcrobot/room/{zone_id}').hex}"


def _map_filter(model, map_id: str):
    column = model.map_id
    # The simulator used unscoped rows before it had a map ID.
    if model is RobotWaypoint:
        legacy_simulator_id = or_(
            model.id.in_(SIMULATOR_LANDMARK_IDS),
            and_(model.id.like("wp-%"), ~model.id.like("wp-%-%"), model.floor == "Sảnh Tầng 1"),
        )
    else:
        legacy_simulator_id = or_(model.id.in_(SIMULATOR_DEFAULT_ZONE_IDS), model.id.startswith("zone_", autoescape=True))
    if map_id == SIMULATOR_MAP_ID:
        return or_(column == map_id, and_(column.is_(None), legacy_simulator_id))
    if map_id == LEGACY_MAP_ID:
        return or_(column == map_id, and_(column.is_(None), ~legacy_simulator_id), column.in_(LEGACY_MAP_ALIASES))
    return column == map_id


class MapRepository(BaseRepository[RobotWaypoint]):
    """
    Repository for Robot Waypoints, Functional Zones, and SLAM Maps.
    """

    def __init__(self, db: AsyncSession):
        super().__init__(db, RobotWaypoint)

    # ---------------- Waypoints ----------------

    async def list_waypoints(self, map_id: Optional[str] = None) -> Sequence[RobotWaypoint]:
        """Fetch waypoints ordered by creation time (all maps when map_id is None)."""
        stmt = select(RobotWaypoint).order_by(RobotWaypoint.created_at, RobotWaypoint.id)
        if map_id:
            stmt = stmt.where(_map_filter(RobotWaypoint, map_id))
        res = await self.db.execute(stmt)
        return res.scalars().all()

    async def get_waypoint_by_id(self, waypoint_id: str) -> Optional[RobotWaypoint]:
        """Fetch a waypoint by ID."""
        stmt = select(RobotWaypoint).where(RobotWaypoint.id == waypoint_id.strip())
        res = await self.db.execute(stmt)
        return res.scalar_one_or_none()

    async def save_or_update_waypoint(
        self,
        id: str,
        name: str,
        x: float,
        y: float,
        yaw: float,
        floor: str,
        type: str = "WAYPOINT",
        description: Optional[str] = "",
        map_id: Optional[str] = None,
    ) -> RobotWaypoint:
        """Create or update a waypoint coordinate (map_id=None keeps the current map)."""
        existing = await self.get_waypoint_by_id(id)
        if existing:
            existing.name = name
            existing.x = x
            existing.y = y
            existing.yaw = yaw
            existing.floor = floor
            existing.type = type or existing.type or "WAYPOINT"
            existing.description = description
            if map_id:
                existing.map_id = map_id
            await self.db.commit()
            await self.db.refresh(existing)
            return existing
        else:
            new_wp = RobotWaypoint(
                id=id,
                name=name,
                x=x,
                y=y,
                yaw=yaw,
                floor=floor,
                type=type or "WAYPOINT",
                description=description,
                map_id=map_id,
            )
            self.db.add(new_wp)
            await self.db.commit()
            await self.db.refresh(new_wp)
            return new_wp

    async def delete_waypoint(self, waypoint_id: str) -> bool:
        """Delete a waypoint by ID."""
        existing = await self.get_waypoint_by_id(waypoint_id)
        if not existing:
            return False
        await self.db.delete(existing)
        await self.db.commit()
        return True

    # ---------------- Zones ----------------

    async def list_zones(self, map_id: Optional[str] = None) -> Sequence[RobotZone]:
        """Fetch functional zones ordered by creation time (all maps when map_id is None)."""
        stmt = select(RobotZone).order_by(RobotZone.created_at)
        if map_id:
            stmt = stmt.where(_map_filter(RobotZone, map_id))
        res = await self.db.execute(stmt)
        return res.scalars().all()

    async def get_zone_by_id(self, zone_id: str) -> Optional[RobotZone]:
        """Fetch a zone by ID."""
        stmt = select(RobotZone).where(RobotZone.id == zone_id.strip())
        res = await self.db.execute(stmt)
        return res.scalar_one_or_none()

    async def save_or_update_zone(
        self,
        id: str,
        name: str,
        x: float,
        y: float,
        width: float,
        height: float,
        type: str = "KEEP_OUT",
        speed_limit: Optional[float] = 0.3,
        floor: str = "Sảnh Tầng 1",
        description: Optional[str] = "",
        map_id: Optional[str] = None,
        yaw: float = 0.0,
        vertices: Optional[list] = None,
        room_waypoint: Optional[dict] = None,
    ) -> RobotZone:
        """Create or update a functional zone (map_id=None keeps the current map)."""
        existing = await self.get_zone_by_id(id)
        was_room = existing is not None and existing.type == "ROOM"
        zone = existing if existing is not None else RobotZone(id=id)
        for key, value in dict(name=name, type=type or "KEEP_OUT", x=x, y=y, width=width, height=height,
                               yaw=yaw, vertices=vertices, speed_limit=speed_limit, floor=floor,
                               description=description, map_id=map_id or zone.map_id).items():
            setattr(zone, key, value)
        if existing is None:
            self.db.add(zone)
        if was_room or zone.type == "ROOM":
            await self._sync_room_waypoint(id, room_waypoint)
        await self.db.commit()
        await self.db.refresh(zone)
        return zone

    async def _sync_room_waypoint(self, zone_id: str, values: Optional[dict] = None) -> None:
        waypoint_id = room_waypoint_id(zone_id)
        waypoint = await self.get_waypoint_by_id(waypoint_id)
        if values is None:
            if waypoint is not None:
                await self.db.delete(waypoint)
            return
        if waypoint is None:
            self.db.add(RobotWaypoint(id=waypoint_id, **values))
        else:
            for key, value in values.items():
                setattr(waypoint, key, value)

    async def delete_zone(self, zone_id: str) -> bool:
        """Delete a functional zone by ID."""
        existing = await self.get_zone_by_id(zone_id)
        if not existing:
            return False
        if existing.type == "ROOM":
            await self._sync_room_waypoint(zone_id)
        await self.db.delete(existing)
        await self.db.commit()
        return True
