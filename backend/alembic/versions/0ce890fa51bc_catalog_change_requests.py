"""Add department service catalog change requests."""

import sqlalchemy as sa
from alembic import op


revision = "0ce890fa51bc"
down_revision = "1ec18b3b5f20"
branch_labels = None
depends_on = None

TABLE = "catalog_change_requests"
INDEXED_COLUMNS = ("department_id", "requester_id", "catalog", "target_id", "status")


def upgrade():
    if sa.inspect(op.get_bind()).has_table(TABLE):
        return  # Application startup can already have created the table.
    op.create_table(
        TABLE,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("department_id", sa.String(50), nullable=False),
        sa.Column("requester_id", sa.String(50), nullable=False),
        sa.Column("requester_name", sa.String(120), nullable=False),
        sa.Column("catalog", sa.String(24), nullable=False),
        sa.Column("operation", sa.String(12), nullable=False),
        sa.Column("target_id", sa.String(80)),
        sa.Column("target_name", sa.String(150), nullable=False),
        sa.Column("revision", sa.String(40)),
        sa.Column("fields", sa.JSON(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("status", sa.String(12), nullable=False),
        sa.Column("review_note", sa.Text()),
        sa.Column("reviewer_id", sa.String(50)),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("reviewed_at", sa.DateTime()),
    )
    for column in INDEXED_COLUMNS:
        op.create_index(f"ix_{TABLE}_{column}", TABLE, [column])


def downgrade():
    op.drop_table(TABLE)
