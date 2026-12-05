"""Move the physical map registry to public under a distinct table name."""

from alembic import op

revision = "d63f9ce27a81"
down_revision = "aa4186c0bd31"


def upgrade() -> None:
    op.rename_table("maps", "physical_maps", schema="robot_maps")
    op.execute("ALTER TABLE robot_maps.physical_maps RENAME CONSTRAINT maps_pkey TO physical_maps_pkey")
    op.execute("ALTER TABLE robot_maps.physical_maps SET SCHEMA public")
    op.execute("DROP SCHEMA robot_maps RESTRICT")


def downgrade() -> None:
    op.execute("CREATE SCHEMA IF NOT EXISTS robot_maps")
    op.execute("ALTER TABLE public.physical_maps SET SCHEMA robot_maps")
    op.execute("ALTER TABLE robot_maps.physical_maps RENAME CONSTRAINT physical_maps_pkey TO maps_pkey")
    op.rename_table("physical_maps", "maps", schema="robot_maps")
