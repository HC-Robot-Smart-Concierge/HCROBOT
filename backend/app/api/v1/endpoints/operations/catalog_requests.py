from datetime import datetime
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.auth import get_current_user, require_admin
from app.core.database import get_db
from app.models.catalog_change_request import CatalogChangeRequest
from app.models.department import Department
from app.models.menu import FoodItem, Menu, MenuItem

from .admin_service_catalog import (
    CATALOGS, catalog_query, catalog_values, live_catalog_entries, refresh_service_knowledge,
    update_catalog_entry, validate_fields,
)
from .shared import create_department_notification


staff_router = APIRouter(prefix="/staff/service-catalog", tags=["Staff Service Catalog"])
review_router = APIRouter(
    prefix="/admin/service-catalog/requests",
    tags=["Service Catalog Review"],
    dependencies=[Depends(require_admin)],
)

DEPARTMENT_CATALOGS = {
    "DEP-RECEPTION": ("reception",),
    "DEP-BELL": ("bell",),
    "DEP-MAINTENANCE": ("maintenance",),
    "DEP-ROOMSERVICE": ("room-service",),
    "DEP-HOUSEKEEPING": ("room-service",),
    "DEP-FB": ("room-service",),
    "DEP-KITCHEN": ("dishes", "menus", "menu-items"),
    "DEP-RESTAURANT": ("dishes", "menus", "menu-items"),
    "DEP-CONCIERGE": ("taxi",),
    "DEP-TAXI": ("taxi",),
}
GUEST_CATALOGS = {"bell", "reception", "taxi"}
ADD_REQUIRED = {
    "types": ("name",),
    "maintenance": ("name_vi", "name_en", "category"),
    "room-service": ("name", "category"),
    "dishes": ("name", "category"),
    "menus": ("name", "category"),
    "menu-items": ("menu_id", "food_item_id", "price"),
    "bell": ("name_vi", "name_en", "category"),
    "reception": ("name_vi", "name_en"),
    "taxi": ("name_vi", "name_en", "hotline"),
}
TICKET_FIELDS = (
    "id", "department_id", "requester_name", "catalog", "operation", "target_id", "target_name",
    "fields", "reason", "status", "review_note", "created_at", "reviewed_at",
)


class StatusChange(BaseModel):
    active: bool
    revision: str


class ChangeRequest(BaseModel):
    catalog: str
    operation: Literal["add", "edit", "delete"]
    target_id: str | None = Field(default=None, max_length=80)
    revision: str | None = None
    fields: dict[str, str | int | float | None] = Field(default_factory=dict, max_length=20)
    reason: str = Field(min_length=1, max_length=2000)


class Review(BaseModel):
    decision: Literal["approved", "rejected"]
    note: str = Field(default="", max_length=2000)


def staff_department(user):
    department_id = user.department_id
    if user.default_dashboard in {"admin_portal", "robot_display"} or not department_id:
        raise HTTPException(status_code=403, detail="Hotel department access required")
    return department_id


def status_field(catalog):
    editable = CATALOGS[catalog][1]
    return "is_available" if "is_available" in editable else "is_active"


def scoped_query(catalog, department_id, *, details=False):
    if catalog not in (*DEPARTMENT_CATALOGS.get(department_id, ()), "types"):
        raise HTTPException(status_code=403, detail="This catalog belongs to another department")
    model = CATALOGS[catalog][0]
    query = (catalog_query(model) if details else select(model)).where(live_catalog_entries(catalog, model))
    if catalog == "types":
        query = query.where(getattr(model, "department_id") == department_id)
    elif catalog in GUEST_CATALOGS:
        query = query.where(getattr(model, "catalog") == catalog)
    return query


def field_specs(catalog, operation):
    model, editable, _ = CATALOGS[catalog]
    fields = [field for field in editable if field != status_field(catalog)]
    required = ADD_REQUIRED[catalog] if operation == "add" else ()
    for field in required:
        if field not in fields:
            fields.insert(0, field)
    fields.sort(key=lambda field: (field not in required, required.index(field) if field in required else 0))
    return [
        {"key": field, "type": model.__table__.columns[field].type.python_type.__name__,
         "required": field in required, "nullable": model.__table__.columns[field].nullable}
        for field in fields
    ]


def ticket_data(ticket):
    return {key: getattr(ticket, key) for key in TICKET_FIELDS}


@staff_router.get("")
async def list_staff_catalogs(user=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    department_id = staff_department(user)
    result = {}
    for catalog in (*DEPARTMENT_CATALOGS.get(department_id, ()), "types"):
        model, editable, references = CATALOGS[catalog]
        query = scoped_query(catalog, department_id, details=True)
        order = model.display_order if hasattr(model, "display_order") else model.created_at
        items = (await db.scalars(query.order_by(order, model.id))).all()
        result[catalog] = {
            "rows": [catalog_values(item, ("id", *references, *editable, "updated_at")) for item in items],
            "status_field": status_field(catalog),
            "add_fields": field_specs(catalog, "add"),
            "edit_fields": field_specs(catalog, "edit"),
        }
    return result


async def load_target(db, catalog, department_id, target_id, revision):
    query = scoped_query(catalog, department_id)
    model = CATALOGS[catalog][0]
    item = await db.scalar(query.where(model.id == target_id).with_for_update(of=model))
    if item is None:
        raise HTTPException(status_code=404, detail="Catalog entry not found")
    if item.updated_at.isoformat() != revision:
        raise HTTPException(status_code=409, detail="The catalog entry has changed")
    return item


@staff_router.patch("/{catalog}/{target_id}/status")
async def change_staff_catalog_status(
    catalog: str, target_id: str, change: StatusChange, user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    item = await load_target(db, catalog, staff_department(user), target_id, change.revision)
    now = datetime.utcnow()
    await update_catalog_entry(db, item, {status_field(catalog): change.active}, now)
    await db.commit()
    return {"updated_at": now.isoformat(), "knowledge_synced": await refresh_service_knowledge(db)}


@staff_router.get("/requests")
async def list_staff_requests(user=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    department_id = staff_department(user)
    tickets = await db.scalars(
        select(CatalogChangeRequest).where(CatalogChangeRequest.department_id == department_id)
        .order_by(CatalogChangeRequest.created_at.desc())
    )
    return [ticket_data(ticket) for ticket in tickets]


@staff_router.post("/requests", status_code=201)
async def submit_catalog_request(
    request: ChangeRequest, user=Depends(get_current_user), db: AsyncSession = Depends(get_db),
):
    department_id = staff_department(user)
    scoped_query(request.catalog, department_id)
    reason = request.reason.strip()
    fields = request.fields
    if not reason:
        raise HTTPException(status_code=422, detail="A reason is required")
    if request.operation == "add":
        if request.target_id or request.revision or any(fields.get(key) is None for key in ADD_REQUIRED[request.catalog]):
            raise HTTPException(status_code=422, detail="Required catalog fields are missing")
        target = None
    else:
        target = await load_target(db, request.catalog, department_id, request.target_id, request.revision)
        if request.operation == "edit":
            fields = {key: value for key, value in fields.items() if getattr(target, key, None) != value}
            if not fields:
                raise HTTPException(status_code=422, detail="No changes supplied")
        elif fields:
            raise HTTPException(status_code=422, detail="Delete requests cannot edit catalog fields")
    model = CATALOGS[request.catalog][0]
    validate_fields(model, [field["key"] for field in field_specs(request.catalog, request.operation)], fields)
    if request.catalog == "bell" and request.operation == "add" and fields["category"] not in {"luggage", "room_move"}:
        raise HTTPException(status_code=422, detail="Choose a luggage or room move service")

    if request.catalog == "menu-items" and request.operation == "add":
        menu, dish = await load_menu_assignment(db, department_id, fields)
        target_name = f"{dish.name} · {menu.name}"
    elif target is not None:
        target_name = getattr(target, "name_vi", None) or getattr(target, "name", None) or target.id
    else:
        target_name = str(fields.get("name_vi") or fields["name"])
    ticket = CatalogChangeRequest(
        department_id=department_id, requester_id=user.id, requester_name=user.full_name,
        catalog=request.catalog, operation=request.operation, target_id=request.target_id,
        target_name=str(target_name)[:150], revision=request.revision, fields=fields, reason=reason,
    )
    db.add(ticket)
    await db.flush()
    await create_department_notification(
        db, department="Admin", title="Service catalog change request",
        description=f"{user.full_name} · {target_name} · {ticket.id}",
        type="Info", request_type="catalog_change",
    )
    result = ticket_data(ticket)
    await db.commit()
    return result


async def load_menu_assignment(db, department_id, fields, *, lock=False):
    menu_query = scoped_query("menus", department_id).where(Menu.id == fields["menu_id"])
    dish_query = scoped_query("dishes", department_id).where(FoodItem.id == fields["food_item_id"])
    menu = await db.scalar(menu_query.with_for_update(of=Menu) if lock else menu_query)
    dish = await db.scalar(dish_query.with_for_update(of=FoodItem) if lock else dish_query)
    if menu is None or dish is None:
        raise HTTPException(status_code=409, detail="The menu or dish is no longer available")
    if await db.scalar(select(MenuItem.id).where(MenuItem.menu_id == menu.id, MenuItem.food_item_id == dish.id)):
        raise HTTPException(status_code=409, detail="This dish is already in the menu")
    return menu, dish


async def create_approved_entry(db, ticket):
    fields = dict(ticket.fields)
    if ticket.catalog == "types":
        if not await db.get(Department, ticket.department_id):
            raise HTTPException(status_code=409, detail="The department no longer exists")
        fields.update(department_id=ticket.department_id, code=f"SVC_{uuid4().hex[:16].upper()}")
    elif ticket.catalog in GUEST_CATALOGS:
        code = f"service_{uuid4().hex[:12]}"
        fields.update(id=f"{ticket.catalog}:{code}", code=code, catalog=ticket.catalog)
        fields.setdefault("category", "request" if ticket.catalog == "reception" else "taxi")
    elif ticket.catalog == "menu-items":
        _, dish = await load_menu_assignment(db, ticket.department_id, fields, lock=True)
        fields.update({key: getattr(dish, key) for key in ("name", "category", "description", "image_url")})
    model = CATALOGS[ticket.catalog][0]
    db.add(model(**fields))


@review_router.get("")
async def list_review_requests(db: AsyncSession = Depends(get_db)):
    tickets = await db.scalars(select(CatalogChangeRequest).order_by(CatalogChangeRequest.created_at.desc()))
    return [ticket_data(ticket) for ticket in tickets]


@review_router.post("/{ticket_id}/review")
async def review_catalog_request(
    ticket_id: str, review: Review, reviewer=Depends(require_admin), db: AsyncSession = Depends(get_db),
):
    ticket = await db.scalar(select(CatalogChangeRequest).where(CatalogChangeRequest.id == ticket_id).with_for_update())
    if ticket is None:
        raise HTTPException(status_code=404, detail="Catalog request not found")
    if ticket.status != "pending":
        raise HTTPException(status_code=409, detail="This request has already been reviewed")
    now = datetime.utcnow()
    approved = review.decision == "approved"
    if approved and ticket.operation == "add":
        await create_approved_entry(db, ticket)
    elif approved:
        item = await load_target(db, ticket.catalog, ticket.department_id, ticket.target_id, ticket.revision)
        if ticket.operation == "edit":
            await update_catalog_entry(db, item, ticket.fields, now)
        elif ticket.catalog == "menu-items":
            await db.delete(item)
        else:
            await update_catalog_entry(db, item, {status_field(ticket.catalog): False}, now)
    ticket.status = review.decision
    ticket.reviewed_at = now
    ticket.reviewer_id = reviewer.id
    ticket.review_note = review.note.strip() or None
    result = ticket_data(ticket)
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(status_code=409, detail="The catalog changed while this request was being reviewed") from exc
    return {**result, "knowledge_synced": not approved or await refresh_service_knowledge(db)}
