"""Shared fixtures.

``neon``: routes EVERY session the app opens (API requests included) into one outer transaction on the real
Neon database, empties the transactional tables inside it, and rolls everything back afterwards, so tests
see a clean schema and nothing persists. Skipped when NEON_DATABASE_URL is not configured.
"""
import pytest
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
    try:
        yield conn
    finally:
        pg._SessionFactory = saved
        outer.rollback()
        conn.close()
