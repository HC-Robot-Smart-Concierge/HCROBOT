import json
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.guest_service_option import GuestServiceOption
from app.services.maintenance_request_service import normalize_text


CATALOG_KEYS = ("bell", "reception", "taxi")
OPTION_FIELDS = ("code", "category", "name_vi", "name_en", "description_vi", "description_en",
                 "hotline", "short_code", "is_active", "display_order")


async def seed_guest_service_options(connection):
    from sqlalchemy.dialects.postgresql import insert as postgres_insert
    from sqlalchemy.dialects.sqlite import insert as sqlite_insert

    path = Path(__file__).with_name("data") / "guest_service_options.json"
    seed = json.loads(path.read_text(encoding="utf-8"))
    rows = [
        {"id": f"{catalog}:{values['code']}", "catalog": catalog, "display_order": order,
         "hotline": None, "short_code": None, **values}
        for catalog, options in seed.items()
        for order, values in enumerate(options)
    ]
    insert = postgres_insert if connection.dialect.name == "postgresql" else sqlite_insert
    await connection.execute(insert(GuestServiceOption).values(rows).on_conflict_do_nothing(index_elements=["id"]))


async def get_guest_service_options(db: AsyncSession, catalog: str, *, active_only: bool = False):
    query = select(GuestServiceOption).where(GuestServiceOption.catalog == catalog)
    if active_only:
        query = query.where(GuestServiceOption.is_active.is_(True))
    return (await db.scalars(query.order_by(GuestServiceOption.display_order, GuestServiceOption.id))).all()


async def get_guest_service_option(db: AsyncSession, catalog: str, code: str):
    return await db.scalar(select(GuestServiceOption).where(GuestServiceOption.id == f"{catalog}:{code}"))


def match_guest_service_option(options, message):
    query = f" {normalize_text(message)} "
    names = (
        (normalize_text(name), option)
        for option in options
        for name in (option.name_vi, option.name_en)
    )
    matches = [(label, option) for label, option in names if len(label) >= 4 and f" {label} " in query]
    return max(matches, key=lambda pair: len(pair[0]))[1] if matches else None
