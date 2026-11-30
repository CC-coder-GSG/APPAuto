"""New-build verification checklist: build_verify_items + Jenkins extras on build_records."""
from alembic import op
import sqlalchemy as sa

revision = '20261130_01'
down_revision = '20261127_01'
branch_labels = None
depends_on = None

_FK = dict(deferrable=True, initially='IMMEDIATE')


def upgrade():
    op.add_column('build_records', sa.Column('svn_revision', sa.String(64), nullable=True))
    op.add_column('build_records', sa.Column('build_started_at', sa.DateTime(), nullable=True))
    op.add_column('build_records', sa.Column('verify_status', sa.String(20), nullable=True))
    op.add_column('build_records', sa.Column('verify_message', sa.String(500), nullable=True))
    op.add_column('build_records', sa.Column('verify_generated_at', sa.DateTime(), nullable=True))

    op.create_table(
        'build_verify_items',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('minor_version_id', sa.Integer(), sa.ForeignKey('versions.id', ondelete='CASCADE', **_FK), nullable=False),
        sa.Column('build_record_id', sa.Integer(), sa.ForeignKey('build_records.id', ondelete='SET NULL', **_FK), nullable=True),
        sa.Column('kind', sa.String(16), nullable=False),
        sa.Column('item_key', sa.String(160), nullable=False),
        sa.Column('ref_id', sa.Integer(), nullable=True),
        sa.Column('text', sa.Text(), nullable=True),
        sa.Column('text_key', sa.String(255), nullable=True),
        sa.Column('related_refs', sa.String(255), nullable=True),
        sa.Column('sources', sa.String(40), nullable=False),
        sa.Column('line_no', sa.Integer(), nullable=True),
        sa.Column('flags', sa.String(255), nullable=False),
        sa.Column('zt_title', sa.Text(), nullable=True),
        sa.Column('zt_status', sa.String(20), nullable=True),
        sa.Column('zt_severity', sa.Integer(), nullable=True),
        sa.Column('zt_pri', sa.Integer(), nullable=True),
        sa.Column('zt_resolution', sa.String(30), nullable=True),
        sa.Column('zt_resolved_by', sa.String(100), nullable=True),
        sa.Column('zt_resolved_at', sa.DateTime(), nullable=True),
        sa.Column('zt_opened_by', sa.String(100), nullable=True),
        sa.Column('zt_assigned_to', sa.String(100), nullable=True),
        sa.Column('zt_synced_at', sa.DateTime(), nullable=True),
        sa.Column('bug_tracking_id', sa.Integer(), sa.ForeignKey('bug_tracking.id', ondelete='SET NULL', **_FK), nullable=True),
        sa.Column('verifier_id', sa.Integer(), sa.ForeignKey('users.id', **_FK), nullable=True),
        sa.Column('assign_mode', sa.String(10), nullable=True),
        sa.Column('assigned_by_id', sa.Integer(), sa.ForeignKey('users.id', **_FK), nullable=True),
        sa.Column('suggested_verifier_id', sa.Integer(), sa.ForeignKey('users.id', **_FK), nullable=True),
        sa.Column('local_state', sa.String(12), nullable=False),
        sa.Column('verified_by_id', sa.Integer(), sa.ForeignKey('users.id', **_FK), nullable=True),
        sa.Column('verified_at', sa.DateTime(), nullable=True),
        sa.Column('comment', sa.Text(), nullable=True),
        sa.Column('followup_bug_id', sa.Integer(), nullable=True),
        sa.Column('merged_into_id', sa.Integer(), sa.ForeignKey('build_verify_items.id', ondelete='SET NULL', **_FK), nullable=True),
        sa.Column('dup_hint_id', sa.Integer(), sa.ForeignKey('build_verify_items.id', ondelete='SET NULL', **_FK), nullable=True),
        sa.Column('similarity', sa.Float(), nullable=True),
        sa.Column('merge_locked', sa.Boolean(), nullable=False),
        sa.Column('prev_item_id', sa.Integer(), sa.ForeignKey('build_verify_items.id', ondelete='SET NULL', **_FK), nullable=True),
        sa.Column('notified_at', sa.DateTime(), nullable=True),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.UniqueConstraint('minor_version_id', 'item_key', name='uq_build_verify_items_minor_key'),
    )
    op.create_index('ix_build_verify_items_id', 'build_verify_items', ['id'])
    op.create_index('ix_build_verify_items_minor_version_id', 'build_verify_items', ['minor_version_id'])
    op.create_index('ix_build_verify_items_build_record_id', 'build_verify_items', ['build_record_id'])
    op.create_index('ix_build_verify_items_ref_id', 'build_verify_items', ['ref_id'])
    op.create_index('ix_build_verify_items_verifier_id', 'build_verify_items', ['verifier_id'])


def downgrade():
    op.drop_table('build_verify_items')
    for col in ('verify_generated_at', 'verify_message', 'verify_status', 'build_started_at', 'svn_revision'):
        op.drop_column('build_records', col)
