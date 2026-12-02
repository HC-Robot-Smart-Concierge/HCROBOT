import uuid
from datetime import datetime
from typing import TYPE_CHECKING, List, Optional
from sqlalchemy import Integer, String, DateTime, Boolean, ForeignKey, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

if TYPE_CHECKING:
    from app.models.account import Account


class Notification(Base):
    __tablename__ = "notifications"

    id: Mapped[str] = mapped_column(String(50), primary_key=True, default=lambda: f"NOTIF-{uuid.uuid4().hex[:8].upper()}")
    
    # Target Account (Optional: can be specific account or entire department)
    account_id: Mapped[Optional[str]] = mapped_column(String(50), ForeignKey("accounts.id", ondelete="CASCADE"), nullable=True, index=True)
    department: Mapped[str] = mapped_column(String(50), nullable=False, index=True) # e.g. 'F&B', 'Housekeeping', 'Bell Services', 'Maintenance', 'Reception', 'All'
    
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str] = mapped_column(String(1000), nullable=False)
    
    request_id: Mapped[Optional[str]] = mapped_column(String(50), nullable=True) # ID of the related order/request
    request_type: Mapped[Optional[str]] = mapped_column(String(50), nullable=True) # 'room_service', 'housekeeping', 'bell_service', 'maintenance', 'reception', 'robot', 'directive'
    
    type: Mapped[str] = mapped_column(String(50), default="Request") # 'Request', 'Warning', 'Robot', 'Directive', 'Info'
    is_read: Mapped[bool] = mapped_column(Boolean, default=False)
    
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    # Relationships
    account: Mapped[Optional["Account"]] = relationship("Account", back_populates="notifications")
    viewer_states: Mapped[List["NotificationUserState"]] = relationship(
        "NotificationUserState",
        back_populates="notification",
        cascade="all, delete-orphan",
    )


class NotificationUserState(Base):
    """Lưu trạng thái đã đọc / đã ẩn thông báo độc lập cho từng tài khoản người xem."""

    __tablename__ = "notification_user_states"
    __table_args__ = (
        UniqueConstraint("notification_id", "viewer_key", name="uq_notification_viewer_state"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    notification_id: Mapped[str] = mapped_column(
        String(50),
        ForeignKey("notifications.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    viewer_key: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    is_read: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    notification: Mapped["Notification"] = relationship("Notification", back_populates="viewer_states")
