"""Per-user read marks for the daily QA Learn articles. Adds one table, touches no existing rows."""
from alembic import op
import sqlalchemy as sa

revision = '20261229_01'
down_revision = '20261217_01'
branch_labels = None
depends_on = None

_FK = dict(deferrable=True, initially='IMMEDIATE')


def upgrade():
    op.create_table(
        'daily_article_reads',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id', **_FK), nullable=False),
        sa.Column('issue_id', sa.Integer(), nullable=False),
        sa.Column('title', sa.String(300), nullable=False),
        sa.Column('read_at', sa.DateTime(), nullable=False),
        sa.UniqueConstraint('user_id', 'issue_id', name='uq_daily_article_read_user_issue'),
    )
    for col in ('id', 'user_id', 'issue_id'):
        op.create_index(f'ix_daily_article_reads_{col}', 'daily_article_reads', [col])


def downgrade():
    op.drop_table('daily_article_reads')
