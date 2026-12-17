"""Requirement co-owners: several people share one requirement, each with their own Zentao test task.

The primary owner stays in requirements.owner_id / zentao_task_id; this table holds the others.
"""
from alembic import op
import sqlalchemy as sa

revision = '20261217_01'
down_revision = '20261207_01'
branch_labels = None
depends_on = None

_FK = dict(deferrable=True, initially='IMMEDIATE')


def upgrade():
    op.create_table(
        'requirement_assignees',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('requirement_id', sa.Integer(), sa.ForeignKey('requirements.id', ondelete='CASCADE', **_FK), nullable=False),
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id', **_FK), nullable=False),
        sa.Column('position', sa.Integer(), nullable=False),
        sa.Column('zentao_task_id', sa.Integer(), nullable=True),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.UniqueConstraint('requirement_id', 'user_id', name='uq_requirement_assignees_req_user'),
    )
    for col in ('id', 'requirement_id', 'user_id', 'zentao_task_id'):
        op.create_index(f'ix_requirement_assignees_{col}', 'requirement_assignees', [col])


def downgrade():
    op.drop_table('requirement_assignees')
