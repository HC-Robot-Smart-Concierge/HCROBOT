"""Global System Settings & System Timezone service.

Persists global hotel profile and active system timezone in `backend/data/system_settings.json`
and provides timezone helpers used across backend modules (date-range filtering, time-based
greetings, workflow scheduling, and API responses).
"""

from __future__ import annotations

import json
import logging
import re
from datetime import datetime, timedelta, timezone, tzinfo
from pathlib import Path
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

logger = logging.getLogger(__name__)

DATA_DIR = Path(__file__).resolve().parents[2] / "data"
SETTINGS_FILE = DATA_DIR / "system_settings.json"

DEFAULT_HOTEL_NAME = "Aurora Grand Hotel"
DEFAULT_HOTEL_ADDRESS = "5 Truong Sa Street, Ngu Hanh Son Ward, Da Nang, Vietnam"
DEFAULT_SYSTEM_TIMEZONE = "Asia/Ho_Chi_Minh"
DEFAULT_PHYSICAL_MAP_ID = "MapLastest"

LEGACY_PLACEHOLDER_ADDRESSES = frozenset({
    "123 main st, cityville",
    "số 123 đường chính, quận trung tâm",
})

# Fixed fallback offsets (hours from UTC) used when OS/Python lacks IANA tzdata (e.g. Windows venv)
TIMEZONE_OFFSETS_HOURS: Dict[str, int] = {
    "Asia/Ho_Chi_Minh": 7,
    "Asia/Bangkok": 7,
    "UTC": 0,
    "Asia/Singapore": 8,
    "Asia/Tokyo": 9,
    "America/New_York": -5,
}

SUPPORTED_TIMEZONES: List[Dict[str, Any]] = [
    {
        "id": "Asia/Ho_Chi_Minh",
        "label": "UTC+07:00 Asia/Ho_Chi_Minh (Vietnam Standard Time)",
        "offset_hours": 7,
    },
    {
        "id": "UTC",
        "label": "UTC+00:00 UTC (Coordinated Universal Time)",
        "offset_hours": 0,
    },
    {
        "id": "Asia/Singapore",
        "label": "UTC+08:00 Asia/Singapore (Singapore Standard Time)",
        "offset_hours": 8,
    },
    {
        "id": "Asia/Tokyo",
        "label": "UTC+09:00 Asia/Tokyo (Japan Standard Time)",
        "offset_hours": 9,
    },
    {
        "id": "America/New_York",
        "label": "UTC-05:00 America/New_York (Eastern Time)",
        "offset_hours": -5,
    },
]

_CANONICAL_TZ_BY_LOWER: Dict[str, str] = {
    tz_id.lower(): tz_id for tz_id in TIMEZONE_OFFSETS_HOURS
}
_LEGACY_UTC_PREFIX_RE = re.compile(r"^UTC[+-]\d{2}:\d{2}\s+", re.IGNORECASE)


def _extract_iana_candidate(value: Optional[str]) -> str:
    raw = str(value or "").strip()
    if not raw:
        return ""
    stripped = _LEGACY_UTC_PREFIX_RE.sub("", raw).strip()
    # Also strip trailing parenthetical labels if accidentally included
    if " (" in stripped:
        stripped = stripped.split(" (", 1)[0].strip()
    return stripped


def is_supported_timezone(value: Optional[str]) -> bool:
    candidate = _extract_iana_candidate(value)
    return candidate.lower() in _CANONICAL_TZ_BY_LOWER


def normalize_timezone(value: Optional[str], default: str = DEFAULT_SYSTEM_TIMEZONE) -> str:
    """Normalize canonical IANA or legacy 'UTC+07:00 Asia/Ho_Chi_Minh' strings to IANA ID."""
    candidate = _extract_iana_candidate(value)
    canonical = _CANONICAL_TZ_BY_LOWER.get(candidate.lower())
    return canonical or default


def normalize_hotel_address(value: Optional[str]) -> str:
    cleaned = str(value or "").strip()
    if not cleaned or cleaned.lower() in LEGACY_PLACEHOLDER_ADDRESSES:
        return DEFAULT_HOTEL_ADDRESS
    return cleaned


def get_tzinfo(tz_name: Optional[str] = None) -> tzinfo:
    """Return a tzinfo for `tz_name` (or active system timezone).

    Uses `zoneinfo.ZoneInfo` when IANA tzdata is available (supporting DST where applicable),
    and falls back to fixed-offset `datetime.timezone` when tzdata is absent on Windows.
    """
    iana = normalize_timezone(tz_name or get_system_timezone())
    if iana == "UTC":
        return timezone.utc
    try:
        return ZoneInfo(iana)
    except Exception:
        offset_hours = TIMEZONE_OFFSETS_HOURS.get(iana, 7)
        return timezone(timedelta(hours=offset_hours), name=iana)


def _default_settings_dict() -> Dict[str, Any]:
    return {
        "hotel_name": DEFAULT_HOTEL_NAME,
        "address": DEFAULT_HOTEL_ADDRESS,
        "system_timezone": DEFAULT_SYSTEM_TIMEZONE,
        "session_timeout": "30 Minutes",
        "force_2fa": True,
        "default_physical_map_id": DEFAULT_PHYSICAL_MAP_ID,
        "updated_at": None,
    }


class SystemSettingsService:
    """Manages global system settings persisted to JSON on disk."""

    def __init__(self, settings_path: Optional[Path] = None):
        self._path: Path = settings_path or SETTINGS_FILE
        self._cache: Optional[Dict[str, Any]] = None
        self._cache_mtime: Optional[float] = None

    @property
    def settings_path(self) -> Path:
        return self._path

    def _sanitize(self, raw: Dict[str, Any]) -> Dict[str, Any]:
        defaults = _default_settings_dict()
        hotel_name = str(raw.get("hotel_name") or "").strip() or defaults["hotel_name"]
        address = normalize_hotel_address(raw.get("address"))
        system_timezone = normalize_timezone(raw.get("system_timezone"))
        session_timeout = str(raw.get("session_timeout") or "").strip() or defaults["session_timeout"]
        force_2fa = bool(raw.get("force_2fa", defaults["force_2fa"]))
        default_physical_map_id = (
            str(raw.get("default_physical_map_id") or "").strip()
            or defaults["default_physical_map_id"]
        )
        updated_at = raw.get("updated_at")
        return {
            "hotel_name": hotel_name,
            "address": address,
            "system_timezone": system_timezone,
            "session_timeout": session_timeout,
            "force_2fa": force_2fa,
            "default_physical_map_id": default_physical_map_id,
            "updated_at": updated_at,
        }

    def _load(self) -> Dict[str, Any]:
        if self._path.exists():
            try:
                mtime = self._path.stat().st_mtime
                if self._cache is not None and self._cache_mtime == mtime:
                    return dict(self._cache)
                with open(self._path, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                if isinstance(raw, dict):
                    sanitized = self._sanitize(raw)
                    self._cache = sanitized
                    self._cache_mtime = mtime
                    return dict(sanitized)
            except Exception as exc:
                logger.warning("[SystemSettings] Failed to read %s: %s", self._path, exc)

        defaults = _default_settings_dict()
        self._cache = defaults
        self._cache_mtime = None
        return dict(defaults)

    def _save(self, data: Dict[str, Any]) -> Dict[str, Any]:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = self._path.with_suffix(".tmp")
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        tmp_path.replace(self._path)
        self._cache = dict(data)
        try:
            self._cache_mtime = self._path.stat().st_mtime
        except OSError:
            self._cache_mtime = None
        return dict(data)

    def get_settings(self) -> Dict[str, Any]:
        data = self._load()
        return {
            **data,
            "supported_timezones": list(SUPPORTED_TIMEZONES),
        }

    def get_timezone(self) -> str:
        return self._load()["system_timezone"]

    def update_settings(self, updates: Dict[str, Any]) -> Dict[str, Any]:
        current = self._load()
        merged = dict(current)

        if "hotel_name" in updates and updates["hotel_name"] is not None:
            cleaned_name = str(updates["hotel_name"]).strip()
            if cleaned_name:
                merged["hotel_name"] = cleaned_name

        if "address" in updates and updates["address"] is not None:
            merged["address"] = normalize_hotel_address(updates["address"])

        if "system_timezone" in updates and updates["system_timezone"] is not None:
            if not is_supported_timezone(updates["system_timezone"]):
                raise ValueError(f"Unsupported timezone: {updates['system_timezone']}")
            merged["system_timezone"] = normalize_timezone(updates["system_timezone"])

        if "session_timeout" in updates and updates["session_timeout"] is not None:
            cleaned_timeout = str(updates["session_timeout"]).strip()
            if cleaned_timeout:
                merged["session_timeout"] = cleaned_timeout

        if "force_2fa" in updates and updates["force_2fa"] is not None:
            merged["force_2fa"] = bool(updates["force_2fa"])

        if "default_physical_map_id" in updates and updates["default_physical_map_id"] is not None:
            cleaned_map_id = str(updates["default_physical_map_id"]).strip()
            if cleaned_map_id:
                merged["default_physical_map_id"] = cleaned_map_id

        merged["updated_at"] = datetime.now(timezone.utc).isoformat()
        saved = self._save(self._sanitize(merged))
        return {
            **saved,
            "supported_timezones": list(SUPPORTED_TIMEZONES),
        }


system_settings_service = SystemSettingsService()


def get_system_settings() -> Dict[str, Any]:
    """Return full active system settings dict."""
    return system_settings_service.get_settings()


def get_system_timezone() -> str:
    """Return active system IANA timezone (e.g. 'Asia/Ho_Chi_Minh')."""
    return system_settings_service.get_timezone()


def get_default_physical_map_id() -> str:
    """Return active default physical SLAM map ID."""
    return str(system_settings_service._load().get("default_physical_map_id") or DEFAULT_PHYSICAL_MAP_ID)


def set_default_physical_map_id(map_id: str) -> str:
    """Persist a new default physical SLAM map ID."""
    saved = system_settings_service.update_settings({"default_physical_map_id": map_id})
    return str(saved.get("default_physical_map_id") or DEFAULT_PHYSICAL_MAP_ID)


def get_system_tzinfo() -> tzinfo:
    """Return active system tzinfo object."""
    return get_tzinfo(get_system_timezone())


def get_system_now() -> datetime:
    """Return timezone-aware current datetime in the configured system timezone."""
    return datetime.now(get_system_tzinfo())


def to_system_datetime(dt: datetime) -> datetime:
    """Convert a UTC-naive or timezone-aware datetime to the active system timezone."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(get_system_tzinfo())
