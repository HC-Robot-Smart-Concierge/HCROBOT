from typing import Optional, List, Sequence, Tuple
from datetime import datetime
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, desc, or_, and_, func
from sqlalchemy.orm import selectinload

from app.models.support_request import SupportRequest
from app.models.service_type import ServiceType
from app.models.department import Department
from app.repositories.base import BaseRepository


class SupportRequestRepository(BaseRepository[SupportRequest]):
    """
    Repository for managing SupportRequest domain entities across all operational
    departments (Reception, Housekeeping, Bell, Maintenance, Concierge, Taxi, Room Service).
    """

    def __init__(self, db: AsyncSession):
        super().__init__(db, SupportRequest)

    async def get_by_id_or_code(
        self, identifier: str, *, for_update: bool = False
    ) -> Optional[SupportRequest]:
        """
        Finds a SupportRequest by system UUID id, or by ticket_code (e.g. REC-123, REQ-REC-123).
        Handles prefix normalizations gracefully.
        """
        target = identifier.strip()
        clean = (
            target.replace("REQ-", "")
            .replace("REC-", "")
            .replace("HK-", "")
            .replace("BELL-", "")
            .replace("BS-", "")
            .replace("CCG-", "")
            .replace("EA-", "")
            .replace("MNT-", "")
            .replace("TX-", "")
            .replace("ORD-", "")
            .strip()
        )

        candidates = [
            target,
            clean,
            f"REC-{clean}",
            f"HK-{clean}",
            f"BELL-{clean}",
            f"BS-{clean}",
            f"CCG-{clean}",
            f"EA-{clean}",
            f"MNT-{clean}",
            f"TX-{clean}",
            f"ORD-{clean}",
            f"REQ-{clean}",
        ]

        stmt = select(SupportRequest).where(
            or_(
                SupportRequest.id.in_(candidates),
                SupportRequest.ticket_code.in_(candidates),
            )
        )
        if for_update:
            stmt = stmt.with_for_update()
        res = await self.db.execute(stmt)
        return res.scalar_one_or_none()

    async def get_active_by_department(
        self,
        department_ids: List[str],
        service_type_ids: List[str],
    ) -> Optional[SupportRequest]:
        """
        Retrieves the highest priority/most recent in-progress or pending request
        excluding finalized statuses.
        """
        excluded_statuses = [
            "completed",
            "done",
            "cancelled",
            "delivered",
            "hoàn tất",
            "đã hoàn thành",
            "hủy",
        ]
        stmt = (
            select(SupportRequest)
            .where(
                or_(
                    SupportRequest.department_id.in_(department_ids),
                    SupportRequest.service_type_id.in_(service_type_ids),
                ),
                func.lower(SupportRequest.status).notin_(excluded_statuses),
            )
            .order_by(
                desc(func.lower(SupportRequest.status) == "in progress"),
                desc(SupportRequest.created_at),
            )
            .limit(1)
        )
        res = await self.db.execute(stmt)
        return res.scalar_one_or_none()

    async def get_recent_by_department(
        self,
        department_ids: List[str],
        service_type_ids: List[str],
        limit: int = 10,
        skip: int = 0,
    ) -> Sequence[SupportRequest]:
        """
        Retrieves recent requests for the given department / service types with SQL offset/limit pagination.
        """
        stmt = (
            select(SupportRequest)
            .where(
                or_(
                    SupportRequest.department_id.in_(department_ids),
                    SupportRequest.service_type_id.in_(service_type_ids),
                )
            )
            .order_by(desc(SupportRequest.created_at))
            .offset(skip)
            .limit(limit)
        )
        res = await self.db.execute(stmt)
        return res.scalars().all()

    async def count_by_department(
        self,
        department_ids: List[str],
        service_type_ids: List[str],
    ) -> int:
        """Returns total count of requests for given department/service types."""
        stmt = (
            select(func.count(SupportRequest.id))
            .where(
                or_(
                    SupportRequest.department_id.in_(department_ids),
                    SupportRequest.service_type_id.in_(service_type_ids),
                )
            )
        )
        res = await self.db.execute(stmt)
        return res.scalar() or 0

    def _emotion_alert_cond(self):
        return or_(
            func.coalesce(SupportRequest.ticket_code, "").like("EA-%"),
            func.coalesce(SupportRequest.source, "") == "HCRobot Emotion AI",
        )

    def _not_emotion_alert_cond(self):
        return and_(
            ~func.coalesce(SupportRequest.ticket_code, "").like("EA-%"),
            func.coalesce(SupportRequest.source, "") != "HCRobot Emotion AI",
        )

    async def close_expired_pending(
        self,
        department_ids: List[str],
        service_type_ids: List[str],
        cutoff_time: datetime,
        new_status: str = "Missed",
    ) -> int:
        """Closes pending live-call requests older than cutoff_time (excludes emotion alerts)."""
        from sqlalchemy import update
        now = datetime.utcnow()
        dept_cond = (
            and_(
                SupportRequest.department_id.in_(department_ids),
                SupportRequest.service_type_id.in_(service_type_ids),
            )
            if department_ids and service_type_ids
            else (
                SupportRequest.department_id.in_(department_ids)
                if department_ids
                else SupportRequest.service_type_id.in_(service_type_ids)
            )
        )
        stmt = (
            update(SupportRequest)
            .where(
                dept_cond,
                self._not_emotion_alert_cond(),
                SupportRequest.status == "Pending",
                SupportRequest.created_at < cutoff_time,
            )
            .values(status=new_status, updated_at=now)
        )
        res = await self.db.execute(stmt)
        await self.db.commit()
        return int(getattr(res, "rowcount", 0) or 0)

    async def close_stale_active_calls(
        self,
        department_ids: List[str],
        service_type_ids: List[str],
        cutoff_time: datetime,
        new_status: str = "Closed",
    ) -> int:
        """Closes stuck in-progress/connected live calls older than cutoff_time (excludes emotion alerts)."""
        from sqlalchemy import update
        now = datetime.utcnow()
        dept_cond = (
            and_(
                SupportRequest.department_id.in_(department_ids),
                SupportRequest.service_type_id.in_(service_type_ids),
            )
            if department_ids and service_type_ids
            else (
                SupportRequest.department_id.in_(department_ids)
                if department_ids
                else SupportRequest.service_type_id.in_(service_type_ids)
            )
        )
        stmt = (
            update(SupportRequest)
            .where(
                dept_cond,
                self._not_emotion_alert_cond(),
                SupportRequest.status.in_(["In Progress", "Connected"]),
                SupportRequest.created_at < cutoff_time,
            )
            .values(status=new_status, updated_at=now)
        )
        res = await self.db.execute(stmt)
        await self.db.commit()
        return int(getattr(res, "rowcount", 0) or 0)

    async def get_active_live_call(
        self,
        department_ids: List[str],
        service_type_ids: List[str],
        active_statuses: Optional[List[str]] = None,
    ) -> Optional[SupportRequest]:
        """Gets the most recent live call in pending or active status."""
        statuses = active_statuses or ["Pending", "In Progress", "Connected"]
        dept_cond = (
            and_(
                SupportRequest.department_id.in_(department_ids),
                SupportRequest.service_type_id.in_(service_type_ids),
            )
            if department_ids and service_type_ids
            else (
                SupportRequest.department_id.in_(department_ids)
                if department_ids
                else SupportRequest.service_type_id.in_(service_type_ids)
            )
        )
        stmt = (
            select(SupportRequest)
            .where(
                dept_cond,
                self._not_emotion_alert_cond(),
                SupportRequest.status.in_(statuses),
            )
            .order_by(desc(SupportRequest.created_at))
            .limit(1)
        )
        res = await self.db.execute(stmt)
        return res.scalar_one_or_none()

    async def count_active_live_calls(
        self,
        department_ids: List[str],
        service_type_ids: List[str],
        active_statuses: Optional[List[str]] = None,
    ) -> int:
        """Counts active live calls."""
        statuses = active_statuses or ["Pending", "In Progress", "Connected"]
        dept_cond = (
            and_(
                SupportRequest.department_id.in_(department_ids),
                SupportRequest.service_type_id.in_(service_type_ids),
            )
            if department_ids and service_type_ids
            else (
                SupportRequest.department_id.in_(department_ids)
                if department_ids
                else SupportRequest.service_type_id.in_(service_type_ids)
            )
        )
        stmt = (
            select(func.count(SupportRequest.id))
            .where(
                dept_cond,
                self._not_emotion_alert_cond(),
                SupportRequest.status.in_(statuses),
            )
        )
        res = await self.db.execute(stmt)
        return res.scalar() or 0

    async def list_by_department_and_status(
        self,
        department_ids: List[str],
        service_type_ids: List[str],
        status: Optional[str] = None,
        exclude_emotion_alerts: bool = False,
    ) -> Sequence[SupportRequest]:
        """List requests by department and optional status."""
        stmt = (
            select(SupportRequest)
            .where(
                or_(
                    SupportRequest.department_id.in_(department_ids),
                    SupportRequest.service_type_id.in_(service_type_ids),
                )
            )
            .order_by(desc(SupportRequest.created_at))
        )
        if exclude_emotion_alerts:
            stmt = stmt.where(self._not_emotion_alert_cond())
        if status and status not in ("All", ""):
            stmt = stmt.where(SupportRequest.status == status)
        res = await self.db.execute(stmt)
        return res.scalars().all()

    async def list_concierge_emotion_alerts(
        self,
        status: Optional[str] = None,
        limit: int = 100,
    ) -> Sequence[SupportRequest]:
        """List unhappy/frustrated guest alerts routed to Concierge, newest first."""
        stmt = (
            select(SupportRequest)
            .where(
                or_(
                    SupportRequest.department_id == "DEP-CONCIERGE",
                    SupportRequest.service_type_id == "ST-CONCIERGE",
                ),
                self._emotion_alert_cond(),
            )
            .order_by(desc(SupportRequest.created_at))
            .limit(limit)
        )
        if status and status not in ("All", ""):
            stmt = stmt.where(SupportRequest.status == status)
        res = await self.db.execute(stmt)
        return res.scalars().all()

    async def count_active_emotion_alerts(self) -> int:
        """Counts active Concierge emotion alerts."""
        stmt = (
            select(func.count(SupportRequest.id))
            .where(
                or_(
                    SupportRequest.department_id == "DEP-CONCIERGE",
                    SupportRequest.service_type_id == "ST-CONCIERGE",
                ),
                self._emotion_alert_cond(),
                SupportRequest.status.in_(["Pending", "Unassigned", "In Progress"]),
            )
        )
        res = await self.db.execute(stmt)
        return res.scalar() or 0

    async def find_recent_emotion_alert(
        self,
        location: str,
        since: datetime,
    ) -> Optional[SupportRequest]:
        """Find an open emotion alert at the same location created at or after `since`."""
        clean_loc = (location or "").strip().lower()
        stmt = (
            select(SupportRequest)
            .where(
                or_(
                    SupportRequest.department_id == "DEP-CONCIERGE",
                    SupportRequest.service_type_id == "ST-CONCIERGE",
                ),
                self._emotion_alert_cond(),
                SupportRequest.status.in_(["Pending", "Unassigned", "In Progress"]),
                func.lower(func.trim(func.coalesce(SupportRequest.room_number, ""))) == clean_loc,
                SupportRequest.created_at >= since,
            )
            .order_by(desc(SupportRequest.created_at))
            .limit(1)
        )
        res = await self.db.execute(stmt)
        return res.scalar_one_or_none()

    async def list_all_with_relations(self) -> Sequence[Tuple[SupportRequest, Optional[ServiceType], Optional[Department]]]:
        """
        Retrieves all support requests joined with ServiceType and Department for unified dashboards.
        """
        stmt = (
            select(SupportRequest, ServiceType, Department)
            .outerjoin(ServiceType, SupportRequest.service_type_id == ServiceType.id)
            .outerjoin(Department, SupportRequest.department_id == Department.id)
            .order_by(desc(SupportRequest.created_at))
        )
        res = await self.db.execute(stmt)
        return [(row[0], row[1], row[2]) for row in res.all()]

    async def ensure_taxi_catalog(self, backfill_orphans: bool = False) -> Tuple[str, str]:
        """Ensure DEP-TAXI and ST-TAXI exist in the database and optionally backfill TX-% rows."""
        return await ensure_taxi_catalog_entities(self.db, backfill_orphans=backfill_orphans)

    async def list_taxi_requests(
        self,
        limit: int = 100,
        skip: int = 0,
    ) -> Sequence[SupportRequest]:
        """List taxi requests including DEP-TAXI/ST-TAXI and unlinked TX-% tickets."""
        stmt = (
            select(SupportRequest)
            .where(
                or_(
                    SupportRequest.department_id == "DEP-TAXI",
                    SupportRequest.service_type_id == "ST-TAXI",
                    func.upper(func.coalesce(SupportRequest.department_id, "")).like("%TAXI%"),
                    func.upper(func.coalesce(SupportRequest.service_type_id, "")).like("%TAXI%"),
                    func.upper(func.coalesce(SupportRequest.ticket_code, "")).like("TX-%"),
                ),
                self._not_emotion_alert_cond(),
            )
            .order_by(desc(SupportRequest.created_at))
            .offset(skip)
            .limit(limit)
        )
        res = await self.db.execute(stmt)
        return res.scalars().all()


async def ensure_taxi_catalog_entities(
    db: AsyncSession,
    backfill_orphans: bool = False,
) -> Tuple[str, str]:
    """Ensure DEP-TAXI department and ST-TAXI service type exist before inserting taxi tickets."""
    from sqlalchemy import update

    dep_stmt = select(Department).where(
        or_(
            Department.id == "DEP-TAXI",
            func.upper(Department.code) == "TAXI",
        )
    )
    dep = (await db.execute(dep_stmt)).scalars().first()
    if not dep:
        dep = Department(
            id="DEP-TAXI",
            code="TAXI",
            name="Taxi & Transportation",
            description="Điều phối xe đưa đón sân bay, taxi hợp đồng và di chuyển khách",
            is_active=True,
        )
        db.add(dep)
        await db.flush()
    elif not dep.is_active:
        dep.is_active = True
        await db.flush()

    svc_stmt = select(ServiceType).where(
        or_(
            ServiceType.id == "ST-TAXI",
            func.upper(ServiceType.code) == "TAXI",
        )
    )
    svc = (await db.execute(svc_stmt)).scalars().first()
    if not svc:
        svc = ServiceType(
            id="ST-TAXI",
            code="TAXI",
            name="Đặt xe taxi đưa đón",
            department_id=dep.id,
            description="Gọi xe taxi hoặc đưa đón sân bay",
            is_active=True,
        )
        db.add(svc)
        await db.flush()
    elif not svc.is_active or svc.department_id != dep.id:
        svc.is_active = True
        svc.department_id = dep.id
        await db.flush()

    if backfill_orphans:
        await db.execute(
            update(SupportRequest)
            .where(
                func.upper(func.coalesce(SupportRequest.ticket_code, "")).like("TX-%"),
                or_(
                    SupportRequest.department_id.is_(None),
                    SupportRequest.service_type_id.is_(None),
                ),
            )
            .values(
                department_id=func.coalesce(SupportRequest.department_id, dep.id),
                service_type_id=func.coalesce(SupportRequest.service_type_id, svc.id),
            )
        )
        await db.flush()

    return dep.id, svc.id
