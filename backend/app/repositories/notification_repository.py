from typing import Optional, List
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, desc, func, and_, or_

from app.models.notification import Notification, NotificationUserState
from app.repositories.base import BaseRepository
from app.schemas.operations_admin_guest import NotificationResponse


class NotificationRepository(BaseRepository[Notification]):
    """
    Repository for managing in-app notifications and per-viewer read/dismissal states.
    """

    def __init__(self, db: AsyncSession):
        super().__init__(db, Notification)

    @staticmethod
    def canonical_department_key(department: Optional[str]) -> str:
        if not department:
            return "admin"
        dep_clean = department.strip().lower()
        if dep_clean in {"", "all", "admin", "executive", "operations admin", "toàn bộ"}:
            return "admin"
        if (
            "f&b" in dep_clean
            or "room" in dep_clean
            or "ẩm thực" in dep_clean
            or "housekeeping" in dep_clean
            or "buồng" in dep_clean
        ):
            return "room_service"
        if "bell" in dep_clean or "hành lý" in dep_clean:
            return "bell_services"
        if "maint" in dep_clean or "kỹ thuật" in dep_clean or "bảo trì" in dep_clean:
            return "maintenance"
        if "reception" in dep_clean or "lễ tân" in dep_clean or "front" in dep_clean:
            return "reception"
        if "kitchen" in dep_clean or "bếp" in dep_clean or "chef" in dep_clean:
            return "kitchen"
        if "concierge" in dep_clean or "trợ lý" in dep_clean or "taxi" in dep_clean or "vận chuyển" in dep_clean:
            return "concierge"
        return dep_clean

    @staticmethod
    def _get_department_aliases(department: str) -> List[str]:
        dep_clean = department.strip().lower()
        aliases = [dep_clean]
        if "f&b" in dep_clean or "room" in dep_clean or "ẩm thực" in dep_clean or "housekeeping" in dep_clean or "buồng" in dep_clean:
            aliases.extend(["f&b", "room service", "room_service", "ẩm thực & f&b", "housekeeping", "buồng phòng"])
        elif "bell" in dep_clean or "hành lý" in dep_clean:
            aliases.extend(["bell services", "bellman", "bell_services", "vận chuyển hành lý"])
        elif "maint" in dep_clean or "kỹ thuật" in dep_clean or "bảo trì" in dep_clean:
            aliases.extend(["maintenance", "kỹ thuật & bảo trì", "kỹ thuật"])
        elif "reception" in dep_clean or "lễ tân" in dep_clean or "front" in dep_clean:
            aliases.extend(["reception", "lễ tân", "front desk"])
        elif "kitchen" in dep_clean or "bếp" in dep_clean or "chef" in dep_clean:
            aliases.extend(["kitchen", "bếp", "nhà bếp", "bếp & ẩm thực"])
        elif "taxi" in dep_clean or "vận chuyển" in dep_clean:
            aliases.extend(["taxi", "đặt xe & vận chuyển", "transportation", "taxi & transportation"])
        elif "concierge" in dep_clean or "trợ lý" in dep_clean:
            aliases.extend([
                "concierge",
                "trợ lý concierge",
                "live support",
                "concierge & live support",
                "taxi",
                "đặt xe & vận chuyển",
                "transportation",
                "taxi & transportation",
            ])
        return aliases

    def _apply_department_filter(self, stmt, department: Optional[str]):
        dep_clean = department.strip().lower() if department else None
        if dep_clean in ["admin", "executive", "operations admin"]:
            # Admin nhận toàn bộ thông báo hệ thống, cảnh báo Robot và điều phối các bộ phận
            return stmt
        if dep_clean and dep_clean not in ["all", "toàn bộ"]:
            aliases = self._get_department_aliases(dep_clean)
            stmt = stmt.where(
                (func.lower(Notification.department).in_(aliases))
                | (Notification.department == "All")
            )
        return stmt

    @staticmethod
    def _serialize_notification(notif: Notification, is_read: bool) -> NotificationResponse:
        return NotificationResponse(
            id=notif.id,
            department=notif.department,
            title=notif.title,
            description=notif.description,
            request_id=notif.request_id,
            request_type=notif.request_type,
            type=notif.type,
            is_read=is_read,
            created_at=notif.created_at,
            updated_at=notif.updated_at,
        )

    async def list_notifications(
        self,
        department: Optional[str] = None,
        limit: int = 50,
        viewer_key: Optional[str] = None,
    ) -> List[NotificationResponse]:
        """Fetch notifications filtered by department alias with isolated per-viewer read/dismiss state."""
        vkey = (viewer_key or "").strip() or f"dept:{self.canonical_department_key(department)}"
        stmt = select(Notification, NotificationUserState).outerjoin(
            NotificationUserState,
            and_(
                NotificationUserState.notification_id == Notification.id,
                NotificationUserState.viewer_key == vkey,
            ),
        )
        stmt = self._apply_department_filter(stmt, department)
        stmt = stmt.where(
            or_(
                NotificationUserState.id.is_(None),
                NotificationUserState.is_deleted.is_(False),
            )
        )
        stmt = stmt.order_by(desc(Notification.created_at)).limit(limit)
        res = await self.db.execute(stmt)
        rows = res.all()
        return [
            self._serialize_notification(notif, bool(state.is_read) if state is not None else False)
            for notif, state in rows
        ]

    async def toggle_read(
        self,
        notification_id: str,
        viewer_key: str,
    ) -> Optional[NotificationResponse]:
        """Toggles the read status of a notification solely for the requesting viewer."""
        notif = await self.get_by_id(notification_id)
        if not notif:
            return None

        state_stmt = select(NotificationUserState).where(
            NotificationUserState.notification_id == notification_id,
            NotificationUserState.viewer_key == viewer_key,
        )
        state = (await self.db.execute(state_stmt)).scalar_one_or_none()
        if state is not None and state.is_deleted:
            return None

        if state is None:
            state = NotificationUserState(
                notification_id=notification_id,
                viewer_key=viewer_key,
                is_read=True,
                is_deleted=False,
            )
            self.db.add(state)
        else:
            state.is_read = not bool(state.is_read)

        await self.db.commit()
        await self.db.refresh(state)
        return self._serialize_notification(notif, bool(state.is_read))

    async def mark_all_read(
        self,
        department: Optional[str] = None,
        viewer_key: Optional[str] = None,
    ) -> int:
        """Marks all matching notifications as read solely for the requesting viewer."""
        vkey = (viewer_key or "").strip() or f"dept:{self.canonical_department_key(department)}"
        id_stmt = self._apply_department_filter(select(Notification.id), department)
        notif_ids = list((await self.db.execute(id_stmt)).scalars().all())
        if not notif_ids:
            return 0

        existing_stmt = select(NotificationUserState).where(
            NotificationUserState.viewer_key == vkey,
            NotificationUserState.notification_id.in_(notif_ids),
        )
        existing_states = {
            s.notification_id: s
            for s in (await self.db.execute(existing_stmt)).scalars().all()
        }

        updated_count = 0
        for nid in notif_ids:
            state = existing_states.get(nid)
            if state is None:
                self.db.add(
                    NotificationUserState(
                        notification_id=nid,
                        viewer_key=vkey,
                        is_read=True,
                        is_deleted=False,
                    )
                )
                updated_count += 1
            elif not state.is_deleted and not state.is_read:
                state.is_read = True
                updated_count += 1

        await self.db.commit()
        return updated_count

    async def dismiss_notification(
        self,
        notification_id: str,
        viewer_key: str,
    ) -> bool:
        """Hides/dismisses a notification solely for the requesting viewer without deleting it for other accounts."""
        notif = await self.get_by_id(notification_id)
        if not notif:
            return False

        state_stmt = select(NotificationUserState).where(
            NotificationUserState.notification_id == notification_id,
            NotificationUserState.viewer_key == viewer_key,
        )
        state = (await self.db.execute(state_stmt)).scalar_one_or_none()
        if state is None:
            state = NotificationUserState(
                notification_id=notification_id,
                viewer_key=viewer_key,
                is_read=True,
                is_deleted=True,
            )
            self.db.add(state)
        else:
            state.is_deleted = True

        await self.db.commit()
        return True
