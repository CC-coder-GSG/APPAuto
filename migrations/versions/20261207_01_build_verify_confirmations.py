"""Build verification checklist: changelog notes are confirmed by everyone instead of claimed by one person.

Backfills one confirmation per note already verified as passed, and releases claims on notes
(only an admin assignment keeps a note single-owner).
"""
from alembic import op
import sqlalchemy as sa

revision = '20261207_01'
down_revision = '20261203_01'
branch_labels = None
depends_on = None

_FK = dict(deferrable=True, initially='IMMEDIATE')

BACKFILL_SQL = """
INSERT INTO build_verify_confirmations (item_id, user_id, created_at)
SELECT i.id, i.verified_by_id, COALESCE(i.verified_at, i.updated_at)
FROM build_verify_items i
WHERE i.kind = 'note' AND i.local_state = 'passed' AND i.verified_by_id IS NOT NULL
  AND (i.assign_mode IS NULL OR i.assign_mode <> 'assign')
  AND NOT EXISTS (SELECT 1 FROM build_verify_confirmations c WHERE c.item_id = i.id)
"""
RELEASE_CLAIMS_SQL = """
UPDATE build_verify_items SET verifier_id = NULL, assign_mode = NULL, assigned_by_id = NULL
WHERE kind = 'note' AND assign_mode = 'claim'
"""


def upgrade():
    op.create_table(
        'build_verify_confirmations',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('item_id', sa.Integer(), sa.ForeignKey('build_verify_items.id', ondelete='CASCADE', **_FK), nullable=False),
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id', **_FK), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.UniqueConstraint('item_id', 'user_id', name='uq_build_verify_confirm_item_user'),
    )
    for col in ('id', 'item_id', 'user_id'):
        op.create_index(f'ix_build_verify_confirmations_{col}', 'build_verify_confirmations', [col])
    op.execute(BACKFILL_SQL)
    op.execute(RELEASE_CLAIMS_SQL)


def downgrade():
    op.drop_table('build_verify_confirmations')
