"""document parsed text columns (no file storage)

Revision ID: 0004
Revises: 0003
"""
from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE patient_documents ADD COLUMN extraction_status VARCHAR(20) NOT NULL DEFAULT 'PENDING'")
    op.execute("ALTER TABLE patient_documents ADD COLUMN warnings JSONB NOT NULL DEFAULT '[]'::jsonb")
    op.execute("ALTER TABLE patient_documents ADD COLUMN parsed_pages JSONB NOT NULL DEFAULT '[]'::jsonb")
    op.execute("ALTER TABLE patient_documents ADD COLUMN parser VARCHAR(30)")


def downgrade() -> None:
    for c in ("parser", "parsed_pages", "warnings", "extraction_status"):
        op.execute(f"ALTER TABLE patient_documents DROP COLUMN {c}")
