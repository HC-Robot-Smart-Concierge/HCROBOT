import uuid
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Optional, List, Dict, Any
from sqlalchemy import String, DateTime, Text, ForeignKey, JSON, Float, Integer
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


def _utcnow_naive() -> datetime:
    """Return UTC naive datetime compatible with TIMESTAMP WITHOUT TIME ZONE."""
    return datetime.now(timezone.utc).replace(tzinfo=None)

if TYPE_CHECKING:
    from app.models.account import Account
    from app.models.department import Department
    from app.models.hotel import Room
    from app.models.service_type import ServiceType
    from app.models.room_service import RoomServiceOrder
    from app.models.robot import Robot


class SupportRequest(Base):
    __tablename__ = "support_requests"

    id: Mapped[str] = mapped_column(String(50), primary_key=True, default=lambda: f"REQ-{uuid.uuid4().hex[:8].upper()}")
    ticket_code: Mapped[str] = mapped_column(String(30), unique=True, index=True) # e.g. 'HK-1042', 'BS-501', 'MN-401', 'REQ-101'
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    
    # Classification & Assignment
    service_type_id: Mapped[Optional[str]] = mapped_column(String(50), ForeignKey("service_types.id", ondelete="SET NULL"), nullable=True, index=True)
    department_id: Mapped[Optional[str]] = mapped_column(String(50), ForeignKey("departments.id", ondelete="SET NULL"), nullable=True, index=True)
    account_id: Mapped[Optional[str]] = mapped_column(String(50), ForeignKey("accounts.id", ondelete="SET NULL"), nullable=True, index=True)
    
    # Location & Context
    room_id: Mapped[Optional[str]] = mapped_column(String(50), ForeignKey("rooms.id", ondelete="SET NULL"), nullable=True, index=True)
    room_number: Mapped[Optional[str]] = mapped_column(String(50), nullable=True, index=True) # e.g. 'Room 412', 'Lobby', or None
    guest_name: Mapped[str] = mapped_column(String(100), default="Hotel Guest")
    guest_phone: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    room_phone: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    source: Mapped[str] = mapped_column(String(50), default="From HCRobot") # 'From HCRobot', 'Front Desk', 'Guest App'
    priority: Mapped[str] = mapped_column(String(50), default="Normal") # 'Low', 'Normal', 'High', 'Urgent'
    status: Mapped[str] = mapped_column(String(50), default="Pending") # 'Pending', 'In Progress', 'Completed', 'Cancelled'
    
    # Assignment fields
    assigned_staff_name: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    assigned_robot_id: Mapped[Optional[str]] = mapped_column(String(50), ForeignKey("robots.id", ondelete="SET NULL"), nullable=True, index=True)

    # Specialized request attributes (Room Service / F&B, Taxi, Custom orders)
    items: Mapped[Optional[List[Dict[str, Any]]]] = mapped_column(JSON, default=list, nullable=True) # e.g. [{"name": "Club Sandwich", "qty": 2, "price": 120000}]
    total_amount: Mapped[float] = mapped_column(Float, default=0.0) # Total monetary value (VND)
    progress: Mapped[int] = mapped_column(Integer, default=0) # 0 - 100%
    est_completion: Mapped[Optional[str]] = mapped_column(String(50), nullable=True) # e.g. '12m', '4 mins'
    extra_data: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSON, default=dict, nullable=True) # For taxi details, custom payloads

    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow_naive)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow_naive, onupdate=_utcnow_naive)

    # Relationships
    service_type: Mapped[Optional["ServiceType"]] = relationship("ServiceType", back_populates="support_requests")
    department: Mapped[Optional["Department"]] = relationship("Department")
    assigned_account: Mapped[Optional["Account"]] = relationship("Account")
    assigned_robot: Mapped[Optional["Robot"]] = relationship("Robot")
    room: Mapped[Optional["Room"]] = relationship("Room", back_populates="support_requests")
    room_service_order: Mapped[Optional["RoomServiceOrder"]] = relationship("RoomServiceOrder", back_populates="support_request", uselist=False)


    def __init__(self, **kwargs):
        # Normalize legacy field aliases
        aliases = {
            "location": "room_number",
            "assigned_to": "assigned_staff_name",
            "reporter": "guest_name",
            "order_number": "ticket_code",
            "note": "description",
        }
        for old_k, new_k in aliases.items():
            if old_k in kwargs:
                val = kwargs.pop(old_k)
                if new_k not in kwargs:
                    kwargs[new_k] = val

        if "category" in kwargs:
            self._category = kwargs.pop("category")
        if "request_type" in kwargs:
            self._request_type = kwargs.pop("request_type")

        # Handle specialized flags like is_service_request, image_url, or request_type
        extra = dict(kwargs.get("extra_data") or {})
        if getattr(self, "_request_type", None):
            extra["request_type"] = self._request_type
        if getattr(self, "_category", None):
            extra["category"] = self._category
        if "is_service_request" in kwargs:
            extra["is_service_request"] = kwargs.pop("is_service_request")
        if "image_url" in kwargs:
            extra["image_url"] = kwargs.pop("image_url")
        if extra:
            kwargs["extra_data"] = extra

        # Strip presentation/client-only labels
        for k in (
            "time_label", "reported_time_label", "created_label",
            "location_details", "guest_tier", "guest_stay_details",
            "attached_media", "transcript", "assistance_status", "assigned_role",
            "notes", "activity_log", "escalated", "priority"
        ):
            kwargs.pop(k, None)

        super().__init__(**kwargs)

    # -------------------------------------------------------------
    # Compatibility properties for Swagger UI & API Responses
    # -------------------------------------------------------------
    @property
    def order_number(self) -> str:
        """Alias for ticket_code (used in Room Service / F&B orders)."""
        if self.ticket_code and self.ticket_code.startswith("ORD-"):
            return self.ticket_code[4:]
        return self.ticket_code or self.id

    @order_number.setter
    def order_number(self, val: str):
        self.ticket_code = val

    @property
    def note(self) -> Optional[str]:
        """Alias for description."""
        return self.description

    @note.setter
    def note(self, val: Optional[str]):
        self.description = val

    @property
    def is_service_request(self) -> bool:
        if self.extra_data and "is_service_request" in self.extra_data:
            return bool(self.extra_data["is_service_request"])
        return False

    @is_service_request.setter
    def is_service_request(self, val: bool):
        extra = dict(self.extra_data or {})
        extra["is_service_request"] = val
        self.extra_data = extra

    @property
    def image_url(self) -> Optional[str]:
        if self.extra_data:
            return self.extra_data.get("image_url")
        return None

    @image_url.setter
    def image_url(self, val: Optional[str]):
        extra = dict(self.extra_data or {})
        extra["image_url"] = val
        self.extra_data = extra

    @property
    def location(self) -> str:
        return self.room_number or "Main Hotel"

    @location.setter
    def location(self, val: str):
        self.room_number = val

    @property
    def assigned_to(self) -> Optional[str]:
        return self.assigned_staff_name

    @assigned_to.setter
    def assigned_to(self, val: Optional[str]):
        self.assigned_staff_name = val

    @property
    def reporter(self) -> Optional[str]:
        return self.guest_name or self.source or "Staff / Guest"

    @reporter.setter
    def reporter(self, val: Optional[str]):
        self.guest_name = val or "Staff / Guest"

    @property
    def time_label(self) -> str:
        return self.created_at.strftime("%I:%M %p").lstrip("0") if self.created_at else "Just now"

    @property
    def request_type(self) -> str:
        if getattr(self, "_request_type", None):
            return self._request_type
        if isinstance(self.extra_data, dict) and self.extra_data.get("request_type"):
            return str(self.extra_data["request_type"])
        if (self.ticket_code or "").upper().startswith("EA-"):
            return "emotion_alert"
        st = (self.service_type_id or "").upper()
        dep = (self.department_id or "").upper()
        text_blob = f"{self.title or ''} {self.description or ''}".lower()
        if "BELL" in st or "LUGGAGE" in st or "BELL" in dep:
            if any(k in text_blob for k in ["thất lạc", "quên đồ", "mất đồ", "rơi đồ", "lost", "missing", "forgot"]):
                return "lost_found"
            if any(k in text_blob for k in ["đổi phòng", "chuyển phòng", "room move"]):
                return "room_move"
            return "luggage"
        if "CONCIERGE" in st or "CONCIERGE" in dep:
            if any(k in text_blob for k in ["khó chịu", "biểu cảm", "bực", "tức giận", "unhappy", "frustrated", "emotion"]):
                return "emotion_alert"
            return "concierge"
        if self.service_type_id:
            if "HOUSEKEEPING" in st:
                return "cleaning"
            elif "TAXI" in st:
                return "taxi"
            elif "MAINTENANCE" in st:
                return "repair"
            elif "RECEPTION" in st:
                return "booking"
            elif "ROOM" in st or "FB" in st:
                return "room_service"
        return "general"

    @request_type.setter
    def request_type(self, val: str):
        self._request_type = val
        extra = dict(self.extra_data or {})
        extra["request_type"] = val
        self.extra_data = extra

    @property
    def bell_service(self) -> Optional[str]:
        """Bellman service key (luggage_delivery, room_move, ...) set by bell_request_service."""
        return (self.extra_data or {}).get("bell_service")

    @property
    def service_labels(self) -> Optional[dict]:
        return (self.extra_data or {}).get("service_labels")

    @property
    def guest_status(self) -> Optional[str]:
        return (self.extra_data or {}).get("guest_status")

    @property
    def contact_phone(self) -> Optional[str]:
        return self.guest_phone or (self.extra_data or {}).get("contact_phone")

    @property
    def contact_email(self) -> Optional[str]:
        return (self.extra_data or {}).get("contact_email")

    @property
    def former_room(self) -> Optional[str]:
        return (self.extra_data or {}).get("former_room")

    @property
    def handover_verification_required(self) -> bool:
        return bool((self.extra_data or {}).get("handover_verification_required", False))

    @property
    def category(self) -> str:
        if getattr(self, "_category", None):
            return self._category
        if self.service_type_id:
            st = self.service_type_id.upper()
            if "BELL" in st:
                return "Bell Services"
            elif "HOUSEKEEPING" in st:
                return "Room Service"
            elif "TAXI" in st:
                return "Taxi & Transportation"
            elif "MAINTENANCE" in st:
                return "Maintenance"
            elif "CONCIERGE" in st:
                return "Concierge & Live Support"
            elif "RECEPTION" in st:
                return "Front Desk & Reception"
            elif "ROOM" in st or "FB" in st:
                return "Food & Beverage / Room Service"
        return "General"

    @category.setter
    def category(self, val: str):
        self._category = val

    @property
    def reported_time_label(self) -> str:
        return self.time_label

    @property
    def created_label(self) -> str:
        return self.time_label

    @property
    def location_details(self) -> dict:
        return {"floor": "Floor 3", "room": self.room_number or "Lobby"}

    # Mock presentation properties
    @property
    def guest_tier(self) -> str: return "Standard Guest"
    @property
    def guest_stay_details(self) -> str: return f"Phòng {self.room_number or 'Lobby'}"
    @property
    def attached_media(self) -> list: return []
    @property
    def transcript(self) -> list: return []
    @property
    def assistance_status(self) -> str: return "Connected" if self.status == "In Progress" else "Pending"
    @property
    def assigned_role(self) -> str: return "Staff"
    @property
    def notes(self) -> list: return []
    @property
    def activity_log(self) -> list: return []
    @property
    def escalated(self) -> bool: return False

# Backward compatibility aliases
HousekeepingRequest = SupportRequest
BellRequest = SupportRequest
MaintenanceRequest = SupportRequest
ReceptionRequest = SupportRequest
from app.models.room_service import RoomServiceOrder, OrderItem

