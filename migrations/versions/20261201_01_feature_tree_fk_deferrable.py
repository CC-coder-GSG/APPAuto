"""Make the feature tree assignment / bug-link FKs deferrable like every other FK.

20261130_03 originally created them as plain FKs; databases already upgraded
need the constraint altered in place (the fixed 03 creates them correctly).
"""
from alembic import op

revision = '20261201_01'
down_revision = '20261130_03'
branch_labels = None
depends_on = None

_FKS = (
    ('feature_tree_assignments', 'feature_tree_assignments_node_id_fkey'),
    ('feature_tree_bug_links', 'feature_tree_bug_links_node_id_fkey'),
)


def upgrade():
    if op.get_bind().dialect.name != 'postgresql':
        return
    for table, name in _FKS:
        op.execute(f'ALTER TABLE {table} ALTER CONSTRAINT {name} DEFERRABLE INITIALLY IMMEDIATE')


def downgrade():
    if op.get_bind().dialect.name != 'postgresql':
        return
    for table, name in _FKS:
        op.execute(f'ALTER TABLE {table} ALTER CONSTRAINT {name} NOT DEFERRABLE')
