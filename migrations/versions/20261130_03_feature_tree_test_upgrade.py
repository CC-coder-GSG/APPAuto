"""Feature tree for full testing: recycle bin, mark results, assignments, bug links, change log."""
from alembic import op
import sqlalchemy as sa

revision = '20261130_03'
down_revision = '20261130_02'
branch_labels = None
depends_on = None

_FK = dict(deferrable=True, initially='IMMEDIATE')


def upgrade():
    op.add_column('feature_tree_nodes', sa.Column('deleted_at', sa.DateTime(), nullable=True))
    op.add_column('feature_tree_nodes', sa.Column('deleted_by', sa.Integer(), nullable=True))
    op.add_column('feature_tree_nodes', sa.Column('deleted_root_id', sa.Integer(), nullable=True))
    op.create_index('ix_feature_tree_nodes_deleted_at', 'feature_tree_nodes', ['deleted_at'])
    op.create_index('ix_feature_tree_nodes_deleted_root_id', 'feature_tree_nodes', ['deleted_root_id'])
    op.add_column('feature_tree_marks', sa.Column('result', sa.String(length=16), nullable=True))

    op.create_table(
        'feature_tree_assignments',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('node_id', sa.Integer(), sa.ForeignKey('feature_tree_nodes.id', ondelete='CASCADE', **_FK), nullable=False),
        sa.Column('version_id', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('assigned_by', sa.Integer(), nullable=True),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.UniqueConstraint('node_id', 'version_id', name='uq_feature_assign_node_ver'),
    )
    for col in ('id', 'node_id', 'version_id', 'user_id'):
        op.create_index(f'ix_feature_tree_assignments_{col}', 'feature_tree_assignments', [col])

    op.create_table(
        'feature_tree_bug_links',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('node_id', sa.Integer(), sa.ForeignKey('feature_tree_nodes.id', ondelete='CASCADE', **_FK), nullable=False),
        sa.Column('version_id', sa.Integer(), nullable=False),
        sa.Column('zentao_bug_id', sa.Integer(), nullable=False),
        sa.Column('created_by', sa.Integer(), nullable=True),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.UniqueConstraint('node_id', 'version_id', 'zentao_bug_id', name='uq_feature_bug_node_ver_bug'),
    )
    for col in ('id', 'node_id', 'version_id', 'zentao_bug_id'):
        op.create_index(f'ix_feature_tree_bug_links_{col}', 'feature_tree_bug_links', [col])

    op.create_table(
        'feature_tree_logs',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('software_id', sa.Integer(), nullable=False),
        sa.Column('node_id', sa.Integer(), nullable=True),
        sa.Column('node_path', sa.String(length=500), nullable=False),
        sa.Column('action', sa.String(length=32), nullable=False),
        sa.Column('detail', sa.String(length=500), nullable=True),
        sa.Column('user_id', sa.Integer(), nullable=True),
        sa.Column('created_at', sa.DateTime(), nullable=False),
    )
    for col in ('id', 'software_id', 'node_id', 'created_at'):
        op.create_index(f'ix_feature_tree_logs_{col}', 'feature_tree_logs', [col])


def downgrade():
    op.drop_table('feature_tree_logs')
    op.drop_table('feature_tree_bug_links')
    op.drop_table('feature_tree_assignments')
    op.drop_column('feature_tree_marks', 'result')
    op.drop_index('ix_feature_tree_nodes_deleted_root_id', table_name='feature_tree_nodes')
    op.drop_index('ix_feature_tree_nodes_deleted_at', table_name='feature_tree_nodes')
    op.drop_column('feature_tree_nodes', 'deleted_root_id')
    op.drop_column('feature_tree_nodes', 'deleted_by')
    op.drop_column('feature_tree_nodes', 'deleted_at')
