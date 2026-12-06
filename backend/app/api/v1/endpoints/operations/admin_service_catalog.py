import asyncio
from datetime import datetime
import logging

from fastapi import APIRouter, Depends, HTTPException
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from sqlalchemy import and_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.v1.endpoints.auth import require_admin
from app.core.database import AsyncSessionLocal, get_db
from app.services.cache.knowledge_revision import invalidate_knowledge_answers
from app.models.catalog_change_request import CatalogChangeRequest
from app.models.guest_service_option import GuestServiceOption
from app.models.maintenance import MaintenanceCatalogItem
from app.models.menu import FoodItem, Menu, MenuItem
from app.models.room_service import RoomServiceCatalogItem
from app.models.service_type import ServiceType
from app.services.rag.service_catalog_index import sync_service_knowledge
from app.services.guest_service_options import CATALOG_KEYS, OPTION_FIELDS, get_guest_service_options

logger = logging.getLogger(__name__)


router = APIRouter(
    prefix="/admin/service-catalog", tags=["Service Catalog"],
    dependencies=[Depends(require_admin)],
)
guest_catalog_router = APIRouter(tags=["Service Catalog"])


@guest_catalog_router.get("/service-options/{catalog}")
async def list_guest_catalog_options(catalog: str, db: AsyncSession = Depends(get_db)):
    if catalog not in CATALOG_KEYS:
        raise HTTPException(status_code=404, detail="Catalog not found")
    options = await get_guest_service_options(db, catalog, active_only=True)
    return [{field: getattr(option, field) for field in OPTION_FIELDS} for option in options]


OPTION_LABELS = ("name_vi", "name_en", "description_vi", "description_en")

# Each catalog declares its editable database fields and reference fields to show alongside them.
CATALOGS = {
    "types": (
        ServiceType, ("name", "description", "is_active"), ("code", "department", "department_id"),
    ),
    "maintenance": (
        MaintenanceCatalogItem,
        ("name_vi", "name_en", "category", "priority", "description_vi", "description_en",
         "estimated_fix_time", "is_active", "display_order"),
        (),
    ),
    "room-service": (
        RoomServiceCatalogItem,
        ("name", "category", "description", "price", "unit", "prep_time", "is_available",
         "display_order", "badge", "image_url"),
        (),
    ),
    "dishes": (
        FoodItem, ("name", "category", "description", "prep_time_minutes", "is_available", "image_url"), (),
    ),
    "menus": (Menu, ("name", "category", "description", "is_active"), ()),
    "menu-items": (
        MenuItem, ("price", "display_order", "is_available"),
        ("name", "menu_name", "category", "description", "currency", "image_url", "menu_id", "food_item_id"),
    ),
    "bell": (GuestServiceOption, (*OPTION_LABELS, "display_order", "is_active"), ("code", "category")),
    "reception": (GuestServiceOption, (*OPTION_LABELS, "is_active"), ("code", "category")),
    "taxi": (
        GuestServiceOption, (*OPTION_LABELS, "hotline", "short_code", "display_order", "is_active"), ("code",),
    ),
}


class CatalogEdit(BaseModel):
    id: str
    revision: str
    fields: dict[str, str | int | float | bool | None] = Field(min_length=1)


class CatalogDocumentEdit(BaseModel):
    entries: list[CatalogEdit] = Field(min_length=1, max_length=2500)


def catalog_query(model):
    query = select(model)
    if model is ServiceType:
        return query.options(selectinload(ServiceType.department))
    if model is MenuItem:
        return query.options(selectinload(MenuItem.menu))
    return query


def catalog_values(item, fields):
    if isinstance(item, ServiceType):
        return {
            field: item.department_name if field == "department" else getattr(item, field)
            for field in fields
        }
    if isinstance(item, MenuItem):
        return {
            **{field: getattr(item, field) for field in fields if field != "menu_name"},
            "menu_name": item.menu.name if item.menu else None,
        }
    return {field: getattr(item, field) for field in fields}


def live_catalog_entries(catalog, model):
    archived = select(CatalogChangeRequest.target_id).where(
        CatalogChangeRequest.catalog == catalog,
        CatalogChangeRequest.operation == "delete",
        CatalogChangeRequest.status == "approved",
        CatalogChangeRequest.target_id.is_not(None),
    )
    visible = ~model.id.in_(archived)
    if model is MenuItem:
        return and_(
            visible,
            MenuItem.menu_id.in_(select(Menu.id).where(live_catalog_entries("menus", Menu))),
            MenuItem.food_item_id.in_(select(FoodItem.id).where(live_catalog_entries("dishes", FoodItem))),
        )
    return visible


@router.get("")
async def get_admin_service_catalog(db: AsyncSession = Depends(get_db)):
    catalogs = {}
    for name, (model, editable, references) in CATALOGS.items():
        # DB rows are the source; include inactive records as well as active ones.
        fields = ("id", *references, *editable, "created_at", "updated_at")
        query = catalog_query(model).where(live_catalog_entries(name, model)).order_by(model.id).execution_options(populate_existing=True)
        if model is GuestServiceOption:
            query = query.where(GuestServiceOption.catalog == name)
        items = (await db.scalars(query)).all()
        catalogs[name] = {
            "columns": fields,
            "editable": editable,
            "rows": [catalog_values(item, fields) for item in items],
        }
    return catalogs


async def refresh_service_knowledge(db: AsyncSession) -> bool:
    try:
        if db.get_bind().dialect.name == "postgresql":
            # Read the committed snapshot after taking the lock so concurrent Admin saves
            # cannot publish an older catalog over a newer one.
            await db.execute(text("SELECT pg_advisory_xact_lock(hashtext('admin_service_catalog_knowledge'))"))
        catalogs = await get_admin_service_catalog(db)
        await run_in_threadpool(sync_service_knowledge, catalogs)
    except Exception:
        logger.exception("Could not synchronize the service catalog with ChromaDB")
        return False
    finally:
        await db.rollback()  # Release the read transaction and its advisory lock.
    return True


_bg_sync_task: asyncio.Task | None = None
_bg_sync_pending = False


async def _run_background_service_knowledge_sync() -> None:
    global _bg_sync_task, _bg_sync_pending
    try:
        while True:
            _bg_sync_pending = False
            try:
                async with AsyncSessionLocal() as session:
                    await refresh_service_knowledge(session)
            except Exception:
                logger.exception("Background service catalog RAG sync failed")
            if not _bg_sync_pending:
                break
    finally:
        _bg_sync_task = None


def schedule_service_knowledge_sync() -> None:
    """Immediately invalidate Redis answer cache and coalesce a lightweight ChromaDB catalog sync in background."""
    global _bg_sync_task, _bg_sync_pending
    invalidate_knowledge_answers()
    _bg_sync_pending = True
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    if _bg_sync_task is None or _bg_sync_task.done():
        _bg_sync_task = loop.create_task(_run_background_service_knowledge_sync())


@router.post("/sync-knowledge")
async def retry_admin_catalog_sync(db: AsyncSession = Depends(get_db)):
    if not await refresh_service_knowledge(db):
        raise HTTPException(status_code=503, detail="Could not synchronize the service catalog with ChromaDB")
    return {"knowledge_synced": True}


def validate_fields(model, allowed, fields):
    if not fields.keys() <= set(allowed):
        raise HTTPException(status_code=422, detail="Invalid catalog fields")
    for field, value in fields.items():
        column = model.__table__.columns[field]
        expected = column.type.python_type
        valid = False
        if value is None:
            valid = column.nullable
        elif expected is str and isinstance(value, str):
            value = value.strip()
            if field == "priority":
                value = value.upper()
            if model is MaintenanceCatalogItem and field == "category":
                value = value.lower()
            fields[field] = value
            limit = column.type.length or 12000
            valid = (bool(value) or column.nullable) and len(value) <= limit
        elif expected is float and type(value) in (float, int):
            valid = 0 <= value <= 1_000_000_000
        elif expected is int and type(value) is int:
            valid = 0 <= value <= (100_000 if field == "display_order" else 1440)
        elif expected is bool:
            valid = type(value) is bool
        if field == "priority" and value not in ("LOW", "NORMAL", "HIGH", "URGENT"):
            valid = False
        if field in ("name_vi", "name_en") and isinstance(value, str) and len(value) < 2:
            valid = False
        if not valid:
            raise HTTPException(status_code=422, detail=f"Invalid value for {field}")


@router.put("/{catalog}")
async def save_admin_catalog_document(
    catalog: str, document: CatalogDocumentEdit, db: AsyncSession = Depends(get_db),
):
    if catalog not in CATALOGS:
        raise HTTPException(status_code=404, detail="Catalog not found")
    model, allowed, _ = CATALOGS[catalog]
    edits = {entry.id: entry for entry in document.entries}
    if len(edits) != len(document.entries):
        raise HTTPException(status_code=422, detail="Duplicate catalog entries")
    for edit in edits.values():
        validate_fields(model, allowed, edit.fields)

    query = select(model).where(model.id.in_(edits), live_catalog_entries(catalog, model))
    if model is GuestServiceOption:
        query = query.where(GuestServiceOption.catalog == catalog)
    items = (await db.scalars(query.order_by(model.id).with_for_update(of=model))).all()
    if len(items) != len(edits) or any(item.updated_at.isoformat() != edits[item.id].revision for item in items):
        raise HTTPException(status_code=409, detail="One or more catalog entries have changed")

    updated_at = datetime.utcnow()
    for item in items:
        await update_catalog_entry(db, item, edits[item.id].fields, updated_at)
    await db.commit()
    synced = await refresh_service_knowledge(db)
    return {"updated": len(items), "knowledge_synced": synced}


async def update_catalog_entry(db, item, fields, updated_at):
    for field, value in fields.items():
        setattr(item, field, value)
    item.updated_at = updated_at
    if isinstance(item, FoodItem):
        snapshot = {
            field: fields[field] for field in ("name", "category", "description", "image_url") if field in fields
        }
        if snapshot:
            await db.execute(
                update(MenuItem).where(MenuItem.food_item_id == item.id).values(**snapshot, updated_at=updated_at)
            )
