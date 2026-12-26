"""Read the department catalogs at their committed state, independently of the RAG index."""
from sqlalchemy import and_, select
from sqlalchemy.orm import contains_eager

from app.models.catalog_change_request import CatalogChangeRequest
from app.models.maintenance import MaintenanceCatalogItem
from app.models.menu import FoodItem, Menu, MenuItem
from app.models.room_service import RoomServiceCatalogItem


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


def dining_available():
    return and_(Menu.is_active, FoodItem.is_available, MenuItem.is_available,
                live_catalog_entries("menu-items", MenuItem))


def dining_query():
    return (select(MenuItem).join(MenuItem.menu).join(MenuItem.food_item)
            .options(contains_eager(MenuItem.menu), contains_eager(MenuItem.food_item))
            .where(dining_available()).execution_options(populate_existing=True))


def room_services_query():
    return select(RoomServiceCatalogItem).where(
        RoomServiceCatalogItem.is_available, live_catalog_entries("room-service", RoomServiceCatalogItem)
    ).execution_options(populate_existing=True)


def maintenance_query():
    return select(MaintenanceCatalogItem).where(
        MaintenanceCatalogItem.is_active, live_catalog_entries("maintenance", MaintenanceCatalogItem)
    ).execution_options(populate_existing=True)


async def dining_options(db):
    # MenuItem.name is a legacy copy. A dish rename must be visible in all its menus.
    rows = await db.scalars(dining_query().order_by(Menu.name, MenuItem.display_order, FoodItem.name, MenuItem.id))
    return [
        dict(id=row.id, menu_id=row.menu_id, menu_name=row.menu.name, food_item_id=row.food_item_id,
             name=row.food_item.name, category=row.food_item.category, price=row.price,
             description=row.food_item.description or "", image_url=row.food_item.image_url,
             prep_time=row.food_item.prep_time_minutes, currency=row.currency or "VND")
        for row in rows
    ]
