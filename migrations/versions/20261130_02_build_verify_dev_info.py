"""Build verification checklist: who changed each item (SVN committers from Jenkins, Zentao real names)."""
from alembic import op
import sqlalchemy as sa

revision = '20261130_02'
down_revision = '20261130_01'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('build_verify_items', sa.Column('dev_info', sa.Text(), nullable=True))


def downgrade():
    op.drop_column('build_verify_items', 'dev_info')
