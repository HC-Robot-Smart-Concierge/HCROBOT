"""Persist the automatic advertising settings."""

from alembic import op
import sqlalchemy as sa

revision = "1ec18b3b5f20"
down_revision = "d42be8aa30f1"
branch_labels = None
depends_on = None


def upgrade():
    table = "advertisement_playback_settings"
    inspector = sa.inspect(op.get_bind())
    if not inspector.has_table(table):
        op.create_table(
            table,
            sa.Column("id", sa.Integer, primary_key=True),
            sa.Column("auto_standby_enabled", sa.Boolean, nullable=False, server_default=sa.true()),
            sa.Column("idle_timeout_seconds", sa.Integer, nullable=False, server_default="60"),
            sa.Column("revision", sa.Integer, nullable=False, server_default="0"),
        )
    elif not any(column["name"] == "revision" for column in inspector.get_columns(table)):
        op.add_column(table, sa.Column("revision", sa.Integer, nullable=False, server_default="0"))


def downgrade():
    op.drop_table("advertisement_playback_settings")
