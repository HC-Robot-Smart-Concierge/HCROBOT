from datetime import datetime
from uuid import uuid4

from sqlalchemy import DateTime, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class CatalogChangeRequest(Base):
    __tablename__ = "catalog_change_requests"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: f"CAT-{uuid4().hex}")
    department_id: Mapped[str] = mapped_column(String(50), index=True)
    requester_id: Mapped[str] = mapped_column(String(50), index=True)
    requester_name: Mapped[str] = mapped_column(String(120))
    catalog: Mapped[str] = mapped_column(String(24), index=True)
    operation: Mapped[str] = mapped_column(String(12))
    target_id: Mapped[str | None] = mapped_column(String(80), index=True)
    target_name: Mapped[str] = mapped_column(String(150))
    revision: Mapped[str | None] = mapped_column(String(40))
    fields: Mapped[dict] = mapped_column(JSON, default=dict)
    reason: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(12), default="pending", index=True)
    review_note: Mapped[str | None] = mapped_column(Text)
    reviewer_id: Mapped[str | None] = mapped_column(String(50))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime)
