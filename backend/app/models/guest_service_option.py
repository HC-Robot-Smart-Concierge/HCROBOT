from datetime import datetime

from sqlalchemy import Boolean, DateTime, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class GuestServiceOption(Base):
    __tablename__ = "guest_service_options"

    id: Mapped[str] = mapped_column(String(80), primary_key=True)
    catalog: Mapped[str] = mapped_column(String(24), index=True)
    code: Mapped[str] = mapped_column(String(48))
    category: Mapped[str] = mapped_column(String(50))
    name_vi: Mapped[str] = mapped_column(String(150))
    name_en: Mapped[str] = mapped_column(String(150))
    description_vi: Mapped[str | None] = mapped_column(Text)
    description_en: Mapped[str | None] = mapped_column(Text)
    hotline: Mapped[str | None] = mapped_column(String(32))
    short_code: Mapped[str | None] = mapped_column(String(16))
    display_order: Mapped[int] = mapped_column(Integer, default=0)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
