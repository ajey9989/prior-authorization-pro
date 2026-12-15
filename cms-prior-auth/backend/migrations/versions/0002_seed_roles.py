"""seed roles

Revision ID: 0002
Revises: 0001
"""
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("INSERT INTO roles(name, description) VALUES ('ADMIN','Administrator'),('REVIEWER','Clinical reviewer'),('VIEWER','Read-only') ON CONFLICT DO NOTHING")


def downgrade() -> None:
    op.execute("DELETE FROM roles WHERE name IN ('ADMIN','REVIEWER','VIEWER')")
