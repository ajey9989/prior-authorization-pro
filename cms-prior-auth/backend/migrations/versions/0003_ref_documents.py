"""CMS reference corpus table

Revision ID: 0003
Revises: 0002
"""
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None

KEYS = ["article_id_numeric", "lcd_id_numeric", "entity_id_numeric", "r_ncd_id"]
NESTED = [("hcpcs_code", "canonical_value"), ("lcd_id", "canonical_value"), ("article_id", "canonical_value"),
          ("ncd_id", "canonical_value"), ("icd10_code", "canonical_value"), ("modifier_code", "canonical_value"),
          ("bill_type_code", "canonical_value"), ("revenue_code", "canonical_value")]


def upgrade() -> None:
    op.execute("""CREATE TABLE ref_documents (
        id BIGSERIAL PRIMARY KEY,
        collection VARCHAR(64) NOT NULL,
        key_hash VARCHAR(40),
        doc JSONB NOT NULL)""")
    op.execute("CREATE UNIQUE INDEX uq_ref_key ON ref_documents (collection, key_hash) WHERE key_hash IS NOT NULL")
    op.execute("CREATE INDEX ix_ref_collection ON ref_documents (collection)")
    for k in KEYS:
        op.execute(f"CREATE INDEX ix_ref_{k} ON ref_documents (collection, (doc #> '{{{k}}}'))")
    for a, b in NESTED:
        op.execute(f"CREATE INDEX ix_ref_{a}_{b} ON ref_documents (collection, (doc #> '{{{a},{b}}}'))")
    op.execute("CREATE INDEX ix_ref_display_id ON ref_documents (collection, (doc #> '{display_id}'))")


def downgrade() -> None:
    op.execute("DROP TABLE ref_documents")
