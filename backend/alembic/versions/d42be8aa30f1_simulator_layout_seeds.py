"""Record simulator map initialization independently of mapped items."""

from alembic import op
import sqlalchemy as sa

revision = "d42be8aa30f1"
down_revision = "c93d28e215fa"
branch_labels = None
depends_on = None


def upgrade():
    if not sa.inspect(op.get_bind()).has_table("simulator_layout_seeds"):
        op.create_table("simulator_layout_seeds", sa.Column("map_id", sa.String(50), primary_key=True))


def downgrade():
    op.drop_table("simulator_layout_seeds")
