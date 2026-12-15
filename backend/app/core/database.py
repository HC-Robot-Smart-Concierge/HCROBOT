import asyncio
import logging
import os
import sys
from typing import Any, AsyncGenerator
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.pool import NullPool
from sqlalchemy.engine import make_url

from app.core.config import settings

logger = logging.getLogger("hcrobot.database")


def connection_pool_limits(database_url: str) -> dict[str, int]:
    url = make_url(database_url)
    # Supavisor session mode keeps one server-side client for every pooled
    # connection, including idle ones. Leave room for other backend sessions.
    if (url.host or '').endswith('pooler.supabase.com') and url.port != 6543:
        return {"pool_size": 3, "max_overflow": 2}
    return {"pool_size": 10, "max_overflow": 10}


async def _resilient_asyncpg_connect(*args: Any, **kwargs: Any):
    """Retry transient asyncpg TCP/TLS handshake timeouts on cloud poolers."""
    import asyncpg

    max_attempts = 5
    last_exc: Exception | None = None
    for attempt in range(1, max_attempts + 1):
        try:
            return await asyncpg.connect(*args, **kwargs)
        except (TimeoutError, asyncio.TimeoutError, OSError) as exc:
            last_exc = exc
            if attempt < max_attempts:
                logger.warning(
                    "[DB] asyncpg connect attempt %d/%d failed (%s); retrying...",
                    attempt,
                    max_attempts,
                    type(exc).__name__,
                )
                await asyncio.sleep(0.15 * attempt)
    assert last_exc is not None
    raise last_exc


connect_args: dict[str, Any] = {}
# Supabase Pooler (Transaction Mode port 6543 / PgBouncer) requires statement_cache_size=0 for asyncpg
if "6543" in settings.async_database_url or "pooler.supabase.com" in settings.async_database_url:
    connect_args["statement_cache_size"] = 0
    connect_args["prepared_statement_cache_size"] = 0
    connect_args["timeout"] = 4
    connect_args["command_timeout"] = 30
    connect_args["async_creator_fn"] = _resilient_asyncpg_connect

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


async def _existing_schema(conn) -> tuple[set[str], dict[str, set[str]]]:
    """Return existing table names and {table_name: {col_names}} in one read-only pass."""
    from sqlalchemy import inspect, text

    if conn.dialect.name == "postgresql":
        rows = (await conn.execute(text(
            "SELECT table_name, column_name FROM information_schema.columns "
            "WHERE table_schema = current_schema()"
        ))).fetchall()
        cols: dict[str, set[str]] = {}
        for table_name, col_name in rows:
            cols.setdefault(table_name, set()).add(col_name)
        return set(cols.keys()), cols

    def _inspect_sqlite(connection):
        insp = inspect(connection)
        tables = set(insp.get_table_names())
        return tables, {t: {c["name"] for c in insp.get_columns(t)} for t in tables}

    return await conn.run_sync(_inspect_sqlite)


async def _ensure_column(
    conn,
    existing_cols: dict[str, set[str]],
    table: str,
    column: str,
    ddl_type: str,
) -> None:
    """Execute ALTER TABLE only when the column is genuinely absent."""
    from sqlalchemy import text

    cols = existing_cols.get(table)
    if cols is None or column in cols:
        return
    await conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {ddl_type}"))
    cols.add(column)


async def init_db() -> None:
    """Create missing database tables and apply backward-compatible schema patches."""
    from sqlalchemy import select, text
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

        existing_tables, existing_cols = await _existing_schema(conn)

        # Workflow schedule settings are metadata, separate from executable steps.
        await _ensure_column(conn, existing_cols, "robot_workflows", "execution_config", "JSON NOT NULL DEFAULT '{}'")

        # Existing installations must retain the orientation when editing zones.
        # Keep this additive patch independent of the legacy optional patches below.
        float_type = "DOUBLE PRECISION" if conn.dialect.name == "postgresql" else "FLOAT"
        await _ensure_column(conn, existing_cols, "zones", "yaw", f"{float_type} NOT NULL DEFAULT 0")
        await _ensure_column(conn, existing_cols, "zones", "vertices", "JSON")
        await _ensure_column(conn, existing_cols, "advertisement_playback_settings", "revision", "INTEGER NOT NULL DEFAULT 0")
        await _ensure_column(conn, existing_cols, "accounts", "active_session_id", "VARCHAR(64)")

        legacy_patches = (
            ("human_support_sessions", "chat_session_id", "VARCHAR(64)"),
            ("advertisements", "title_en", "VARCHAR(200)"),
            ("advertisements", "description_en", "TEXT"),
            ("advertisements", "facility_key", "VARCHAR(80)"),
            ("advertisements", "target_gender", "VARCHAR(20) DEFAULT 'ALL'"),
            ("advertisements", "target_age_group", "VARCHAR(30) DEFAULT 'ALL'"),
            ("advertisements", "auto_play", "BOOLEAN DEFAULT FALSE"),
            ("human_support_sessions", "account_id", "VARCHAR(50)"),
            ("human_support_sessions", "recording_url", "TEXT"),
            ("human_support_sessions", "recording_public_id", "VARCHAR(150)"),
            ("human_support_sessions", "recording_duration", "INTEGER"),
            ("human_support_sessions", "recording_status", "VARCHAR(30) DEFAULT 'ready'"),
            ("human_support_sessions", "thumbnail_url", "TEXT"),
            ("human_support_sessions", "call_started_at", "TIMESTAMP"),
            ("human_support_sessions", "call_ended_at", "TIMESTAMP"),
            ("support_requests", "priority", "VARCHAR(20) DEFAULT 'NORMAL'"),
            ("robots", "serial_number", "VARCHAR(80)"),
            ("robots", "firmware_version", "VARCHAR(50)"),
            ("robots", "mac_address", "VARCHAR(32)"),
            ("robots", "notes", "TEXT"),
        )
        try:
            for table, column, ddl_type in legacy_patches:
                await _ensure_column(conn, existing_cols, table, column, ddl_type)
            # Xóa bảng maps theo yêu cầu không lưu bản đồ vào CSDL
            if "maps" in existing_tables:
                await conn.execute(text("DROP TABLE IF EXISTS maps CASCADE;"))
        except Exception:
            pass


