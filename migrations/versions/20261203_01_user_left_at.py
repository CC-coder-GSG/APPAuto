"""Departed staff: users.left_at keeps history in team stats but hides them from pickers."""
from alembic import op
import sqlalchemy as sa

revision = '20261203_01'
down_revision = '20261201_01'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('users', sa.Column('left_at', sa.Date(), nullable=True))


def downgrade():
    op.drop_column('users', 'left_at')
