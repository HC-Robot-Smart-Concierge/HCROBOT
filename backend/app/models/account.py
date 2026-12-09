import uuid
from datetime import datetime
from typing import TYPE_CHECKING, Optional, List
from sqlalchemy import String, Integer, DateTime, Boolean, Text, ForeignKey
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

if TYPE_CHECKING:
    from app.models.department import Department
    from app.models.notification import Notification


class Account(Base):
    __tablename__ = "accounts"

    id: Mapped[str] = mapped_column(String(50), primary_key=True, default=lambda: f"ACC-{uuid.uuid4().hex[:8].upper()}")
    username: Mapped[str] = mapped_column(String(50), unique=True, index=True, default=lambda: f"user_{uuid.uuid4().hex[:6]}")
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False, default="")
    code: Mapped[str] = mapped_column(String(20), unique=True, index=True) # e.g. 'MS', 'JD', 'ER', 'MV'
    full_name: Mapped[str] = mapped_column(String(100), nullable=False)
    role: Mapped[str] = mapped_column(String(50), default="STAFF") # 'ADMIN', 'STAFF', 'MANAGER', 'GUEST'
    
    # Foreign key to Department
    department_id: Mapped[Optional[str]] = mapped_column(String(50), ForeignKey("departments.id", ondelete="SET NULL"), nullable=True, index=True)
    
    default_dashboard: Mapped[str] = mapped_column(String(50), default="room_service") # 'reception', 'room_service', 'bell_services', 'maintenance', 'admin_map'
    location: Mapped[str] = mapped_column(String(100), default="Main Hotel") # e.g. 'Floor 3', 'Lobby', 'Floor 5'
    status: Mapped[str] = mapped_column(String(50), default="available") # 'available', 'busy', 'off_shift'
    avatar_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    email: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    phone: Mapped[Optional[str]] = mapped_column(String(50), nullable=True, default="+84 90 123 4567")
    is_fallback_agent: Mapped[bool] = mapped_column(Boolean, default=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    active_session_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    # Relationships
    department_rel: Mapped[Optional["Department"]] = relationship("Department", back_populates="accounts", lazy="selectin")
    notifications: Mapped[List["Notification"]] = relationship("Notification", back_populates="account")

    @property
    def department_name(self) -> Optional[str]:
        # Tránh trigger IO đồng bộ (MissingGreenlet) trong môi trường async SQLAlchemy
        dept = self.__dict__.get("department_rel")
        if dept and getattr(dept, "name", None):
            return dept.name
        if self.department_id:
            dept_map = {
                "DEP-HOUSEKEEPING": "Room Service",
                "DEP-BELL": "Bell Services",
                "DEP-TAXI": "Taxi & Transportation",
                "DEP-MAINTENANCE": "Maintenance & Engineering",
                "DEP-RECEPTION": "Front Desk & Reception",
                "DEP-CONCIERGE": "Concierge & Live Support",
                "DEP-ROOMSERVICE": "Room Service",
                "DEP-KITCHEN": "Kitchen",
                "DEP-FB": "Room Service",
                "DEP-RESTAURANT": "Kitchen",
            }
            if self.department_id in dept_map:
                return dept_map[self.department_id]
        return "General"

    @property
    def department(self) -> str:
        return self.department_name or "General"

    @department.setter
    def department(self, val: Optional[str]):
        # No-op setter for backward compatibility with Staff(**kwargs)
        pass

    # TODO (Phase sau): Kích hoạt khi chạy migration thêm assigned_account_id/created_by_account_id vào management_directives trong DB
    # directives_assigned: Mapped[List["ManagementDirective"]] = relationship(
    #     "ManagementDirective", foreign_keys="ManagementDirective.assigned_account_id", back_populates="assigned_account"
    # )
    # directives_created: Mapped[List["ManagementDirective"]] = relationship(
    #     "ManagementDirective", foreign_keys="ManagementDirective.created_by_account_id", back_populates="created_by_account"
    # )
