"""Register physical maps stored in the private map bucket."""

from alembic import op
import sqlalchemy as sa

revision = "f74c1c8d295a"
down_revision = "0ce890fa51bc"


def upgrade() -> None:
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
    )
    if op.get_bind().dialect.name == "postgresql":
        op.execute("ALTER TABLE maps ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_table("maps")
