"""Shared fixtures.

``neon``: routes EVERY session the app opens (API requests included) into one outer transaction on the real
Neon database, empties the transactional tables inside it, and rolls everything back afterwards, so tests
see a clean schema and nothing persists. Skipped when NEON_DATABASE_URL is not configured.
"""
import pytest

collect_ignore = ["legacy_pre_neon"]
from sqlalchemy import text
from sqlalchemy.orm import sessionmaker

from app.core.config import settings
from app.db import pg

TX_TABLES = ["notifications", "notification_reads", "audit_logs", "reviewer_actions", "reviewer_assignments", "review_comments",
             "authorization_decisions", "evidence_matches", "evaluations", "ai_analyses", "evidence_packets", "clinical_evidence",
             "document_extractions", "patient_documents", "diagnoses", "procedures", "authorization_requests", "insurance_records",
             "patients", "providers"]


@pytest.fixture()
def neon():
    if not settings.neon_database_url.strip():
        pytest.skip("NEON_DATABASE_URL not set")
    engine = pg.get_engine()
    conn = engine.connect()
    outer = conn.begin()
    saved = pg._SessionFactory
    pg._SessionFactory = sessionmaker(bind=conn, expire_on_commit=False, join_transaction_mode="create_savepoint")
    for t in TX_TABLES:
        conn.execute(text(f"DELETE FROM {t}"))
    from app.db.ref import clear_ref_cache
    clear_ref_cache()
    try:
        yield conn
    finally:
        clear_ref_cache()
        pg._SessionFactory = saved
        outer.rollback()
        conn.close()


REF_TABLE_COLLECTIONS = ["ncds", "lcds", "articles", "lcd_hcpcs", "article_hcpcs", "ncd_hcpcs"]


@pytest.fixture()
def ref(neon):
    """The CMS reference collections used by the policy endpoints, emptied inside the rolled-back transaction."""
    for c in REF_TABLE_COLLECTIONS:
        neon.execute(text("DELETE FROM ref_documents WHERE collection = :c"), {"c": c})
    from app.db.ref import clear_ref_cache
    clear_ref_cache()
    from app.db.ref import get_ref_db
    return get_ref_db()
