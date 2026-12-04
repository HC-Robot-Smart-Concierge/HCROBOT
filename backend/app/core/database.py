import os
import sys
from typing import Any, AsyncGenerator
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.pool import NullPool
from sqlalchemy.engine import make_url

from app.core.config import settings


def connection_pool_limits(database_url: str) -> dict[str, int]:
    url = make_url(database_url)
    # Supavisor session mode keeps one server-side client for every pooled
    # connection, including idle ones. Leave room for other backend sessions.
    if (url.host or '').endswith('pooler.supabase.com') and url.port != 6543:
        return {"pool_size": 3, "max_overflow": 2}
    return {"pool_size": 10, "max_overflow": 10}

connect_args: dict[str, Any] = {}
# Supabase Pooler (Transaction Mode port 6543 / PgBouncer) requires statement_cache_size=0 for asyncpg
if "6543" in settings.async_database_url or "pooler.supabase.com" in settings.async_database_url:
    connect_args["statement_cache_size"] = 0

# In tests or CI, use NullPool so connections aren't tied to closed event loops
engine_kwargs: dict[str, Any] = {
    "echo": False,
    "future": True,
    "connect_args": connect_args,
}
if os.getenv("TESTING") == "1" or "pytest" in sys.modules:
    engine_kwargs["poolclass"] = NullPool
else:
    engine_kwargs["pool_pre_ping"] = True
    engine_kwargs["pool_recycle"] = 300
    engine_kwargs.update(connection_pool_limits(settings.async_database_url))

# Create Async SQLAlchemy Engine
engine = create_async_engine(
    settings.async_database_url,
    **engine_kwargs
)

# Async Session Factory
AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autocommit=False,
    autoflush=False,
)


class Base(DeclarativeBase):
    """Base declarative class for all SQLAlchemy ORM models."""
    pass


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """Dependency generator for getting Async SQLAlchemy DB session."""
    async with AsyncSessionLocal() as session:
        try:
            yield session
        finally:
            await session.close()


async def init_db() -> None:
    """Create missing database tables and apply backward-compatible schema patches."""
    from sqlalchemy import inspect, select, text
    from sqlalchemy.dialects.postgresql import insert as postgres_insert
    from sqlalchemy.dialects.sqlite import insert as sqlite_insert
    from app.api.v1.endpoints.operations.maintenance import DEFAULT_MAINTENANCE_CATALOG
    from app.api.v1.endpoints.operations.room_service import DEFAULT_ROOM_SERVICE_CATALOG
    from app.models.maintenance import MaintenanceCatalogItem
    from app.models.room_service import RoomServiceCatalogItem
    from app.services.guest_service_options import seed_guest_service_options

    async with engine.begin() as conn:
        if conn.dialect.name == "postgresql":
            # Prevent startup DDL from hanging indefinitely when another pooled session is idle in transaction.
            await conn.execute(text("SET LOCAL lock_timeout = '3s'"))

        await conn.run_sync(Base.metadata.create_all)
        await seed_guest_service_options(conn)
        insert = postgres_insert if conn.dialect.name == "postgresql" else sqlite_insert
        for model, entries in (
            (MaintenanceCatalogItem, DEFAULT_MAINTENANCE_CATALOG),
            (RoomServiceCatalogItem, DEFAULT_ROOM_SERVICE_CATALOG),
        ):
            if not await conn.scalar(select(model.id).limit(1)):
                await conn.execute(insert(model).values(entries).on_conflict_do_nothing(index_elements=["id"]))

        # Inspect existing columns BEFORE issuing ALTER TABLE:
        # PostgreSQL `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` still acquires AccessExclusiveLock,
        # which blocks startup indefinitely if any other session is `idle in transaction` on the table.
        patch_tables = (
            "robot_workflows",
            "zones",
            "advertisement_playback_settings",
            "human_support_sessions",
            "advertisements",
            "support_requests",
            "robots",
        )
        if conn.dialect.name == "postgresql":
            rows = (
                await conn.execute(
                    text(
                        "SELECT table_name, column_name "
                        "FROM information_schema.columns "
                        "WHERE table_schema = current_schema() AND table_name = ANY(:tables)"
                    ),
                    {"tables": list(patch_tables)},
                )
            ).fetchall()
            existing_columns: dict[str, set[str]] = {}
            for tbl, col in rows:
                existing_columns.setdefault(tbl, set()).add(col)

            existing_tables = {
                row[0]
                for row in (
                    await conn.execute(
                        text(
                            "SELECT table_name FROM information_schema.tables "
                            "WHERE table_schema = current_schema() AND table_name = ANY(:tables)"
                        ),
                        {"tables": [*patch_tables, "maps"]},
                    )
                ).fetchall()
            }
        else:
            def _inspect_sqlite(sync_conn):
                insp = inspect(sync_conn)
                tables = set(insp.get_table_names())
                cols = {
                    tbl: {c["name"] for c in insp.get_columns(tbl)}
                    for tbl in patch_tables
                    if tbl in tables
                }
                return tables, cols

            existing_tables, existing_columns = await conn.run_sync(_inspect_sqlite)

        def _missing(table: str, column: str) -> bool:
            return table in existing_tables and column not in existing_columns.get(table, set())

        # Workflow schedule settings are metadata, separate from executable steps.
        if _missing("robot_workflows", "execution_config"):
            await conn.execute(text("ALTER TABLE robot_workflows ADD COLUMN execution_config JSON NOT NULL DEFAULT '{}'"))

        # Existing installations must retain the orientation when editing zones.
        # Keep this additive patch independent of the legacy optional patches below.
        if conn.dialect.name == "postgresql":
            if _missing("zones", "yaw"):
                await conn.execute(text("ALTER TABLE zones ADD COLUMN IF NOT EXISTS yaw DOUBLE PRECISION NOT NULL DEFAULT 0"))
            if _missing("zones", "vertices"):
                await conn.execute(text("ALTER TABLE zones ADD COLUMN IF NOT EXISTS vertices JSON"))
            if _missing("advertisement_playback_settings", "revision"):
                await conn.execute(text(
                    "ALTER TABLE IF EXISTS advertisement_playback_settings "
                    "ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 0"
                ))
        else:
            if _missing("zones", "yaw"):
                await conn.execute(text("ALTER TABLE zones ADD COLUMN yaw FLOAT NOT NULL DEFAULT 0"))
            if _missing("zones", "vertices"):
                await conn.execute(text("ALTER TABLE zones ADD COLUMN vertices JSON"))

        legacy_patches = (
            ("human_support_sessions", "chat_session_id", "ALTER TABLE human_support_sessions ADD COLUMN IF NOT EXISTS chat_session_id VARCHAR(64);"),
            ("advertisements", "title_en", "ALTER TABLE advertisements ADD COLUMN IF NOT EXISTS title_en VARCHAR(200);"),
            ("advertisements", "description_en", "ALTER TABLE advertisements ADD COLUMN IF NOT EXISTS description_en TEXT;"),
            ("advertisements", "facility_key", "ALTER TABLE advertisements ADD COLUMN IF NOT EXISTS facility_key VARCHAR(80);"),
            ("advertisements", "target_gender", "ALTER TABLE advertisements ADD COLUMN IF NOT EXISTS target_gender VARCHAR(20) DEFAULT 'ALL';"),
            ("advertisements", "target_age_group", "ALTER TABLE advertisements ADD COLUMN IF NOT EXISTS target_age_group VARCHAR(30) DEFAULT 'ALL';"),
            ("advertisements", "auto_play", "ALTER TABLE advertisements ADD COLUMN IF NOT EXISTS auto_play BOOLEAN DEFAULT FALSE;"),
            ("human_support_sessions", "account_id", "ALTER TABLE human_support_sessions ADD COLUMN IF NOT EXISTS account_id VARCHAR(50);"),
            ("human_support_sessions", "recording_url", "ALTER TABLE human_support_sessions ADD COLUMN IF NOT EXISTS recording_url TEXT;"),
            ("human_support_sessions", "recording_public_id", "ALTER TABLE human_support_sessions ADD COLUMN IF NOT EXISTS recording_public_id VARCHAR(150);"),
            ("human_support_sessions", "recording_duration", "ALTER TABLE human_support_sessions ADD COLUMN IF NOT EXISTS recording_duration INTEGER;"),
            ("human_support_sessions", "recording_status", "ALTER TABLE human_support_sessions ADD COLUMN IF NOT EXISTS recording_status VARCHAR(30) DEFAULT 'ready';"),
            ("human_support_sessions", "thumbnail_url", "ALTER TABLE human_support_sessions ADD COLUMN IF NOT EXISTS thumbnail_url TEXT;"),
            ("human_support_sessions", "call_started_at", "ALTER TABLE human_support_sessions ADD COLUMN IF NOT EXISTS call_started_at TIMESTAMP;"),
            ("human_support_sessions", "call_ended_at", "ALTER TABLE human_support_sessions ADD COLUMN IF NOT EXISTS call_ended_at TIMESTAMP;"),
            ("support_requests", "priority", "ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS priority VARCHAR(20) DEFAULT 'NORMAL';"),
            ("robots", "serial_number", "ALTER TABLE robots ADD COLUMN IF NOT EXISTS serial_number VARCHAR(80);"),
            ("robots", "firmware_version", "ALTER TABLE robots ADD COLUMN IF NOT EXISTS firmware_version VARCHAR(50);"),
            ("robots", "notes", "ALTER TABLE robots ADD COLUMN IF NOT EXISTS notes TEXT;"),
        )
        try:
            for tbl, col, ddl in legacy_patches:
                if _missing(tbl, col):
                    await conn.execute(text(ddl))
            # Xóa bảng maps theo yêu cầu không lưu bản đồ vào CSDL
            if "maps" in existing_tables:
                await conn.execute(text("DROP TABLE IF EXISTS maps CASCADE;"))
        except Exception:
            pass


