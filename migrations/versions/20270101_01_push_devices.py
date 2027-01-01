"""iPhones registered for push notifications. Adds one table, touches no existing rows."""
from alembic import op
import sqlalchemy as sa

revision = '20270101_01'
down_revision = '20261229_01'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'push_devices',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE', deferrable=True, initially='IMMEDIATE'), nullable=False),
        sa.Column('token', sa.String(200), nullable=False, unique=True),
        sa.Column('sandbox', sa.Boolean(), nullable=False),
        sa.Column('session_hash', sa.String(64), nullable=False),
        sa.Column('notified_day', sa.String(10), nullable=True),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
    )
    for col in ('id', 'user_id'):
        op.create_index(f'ix_push_devices_{col}', 'push_devices', [col])


def downgrade():
    op.drop_table('push_devices')
