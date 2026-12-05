"""Keep the physical map registry separate from the legacy public maps table."""

from alembic import op
import sqlalchemy as sa

revision = "aa4186c0bd31"
down_revision = "f74c1c8d295a"


def upgrade() -> None:
    op.execute("CREATE SCHEMA IF NOT EXISTS robot_maps")
    inspector = sa.inspect(op.get_bind())
    existing = (
        {column["name"] for column in inspector.get_columns("maps", schema="public")}
        if inspector.has_table("maps", schema="public")
        else set()
    )
    if {"storage_path", "yaml_sha256", "pgm_sha256", "layout"} <= existing:
        op.execute("ALTER TABLE public.maps SET SCHEMA robot_maps")
    else:
        op.create_table(
            "maps",
            sa.Column("id", sa.String(80), primary_key=True),
            sa.Column("name", sa.String(100), nullable=False),
            sa.Column("storage_path", sa.Text(), nullable=False),
            sa.Column("version", sa.Integer(), nullable=False),
            sa.Column("yaml_sha256", sa.String(64), nullable=False),
            sa.Column("pgm_sha256", sa.String(64), nullable=False),
            sa.Column("layout", sa.JSON(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            schema="robot_maps",
        )
    op.execute("ALTER TABLE robot_maps.maps ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.execute("ALTER TABLE robot_maps.maps SET SCHEMA public")
