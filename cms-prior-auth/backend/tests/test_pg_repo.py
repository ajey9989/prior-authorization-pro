"""Integration tests against a REAL Neon PostgreSQL database (NEON_DATABASE_URL).

Every test runs inside a transaction that is rolled back, so nothing is persisted.
Skipped automatically when NEON_DATABASE_URL is not configured.
"""
import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.core.config import settings
from app.db import models as m
from app.db import pg
from app.db.repos import core as repo

pytestmark = pytest.mark.skipif(not settings.neon_database_url.strip(), reason="NEON_DATABASE_URL not set")


@pytest.fixture()
def s():
    pg.get_engine()
    conn = pg.get_engine().connect()
    trans = conn.begin()
    from sqlalchemy.orm import Session
    sess = Session(bind=conn, join_transaction_mode="create_savepoint", expire_on_commit=False)
    try:
        yield sess
    finally:
        sess.close()
        trans.rollback()
        conn.close()


def uid(p="T"):
    return f"{p}-{uuid.uuid4().hex[:8]}"


def make_case(s, state="CO"):
    pk, rk = uid("PT"), uid("REQ")
    repo.upsert_patient({"patient_id": pk, "first_name": "Test", "last_name": "Patient", "dob": "1950-01-02", "gender": "F",
                         "state_code": state, "insurance_plan": "Medicare Part B", "member_id": "X1"}, s)
    repo.create_request({"authorization_id": rk, "patient_id": pk, "requested_service": {"code": "E0601"}, "diagnosis_codes": ["G47.33"],
                         "request_date": "2026-12-01", "state_code": state}, s)
    return pk, rk


def decision(rk, disp="PEND", n=None):
    return {"decision_id": n or uid("DEC"), "evaluation_id": uid("EV"), "authorization_id": rk, "recommended_disposition": disp,
            "decision_certainty": "LOW", "missing_information": [{"description": "x"}], "created_at": "2026-12-02T10:00:00+00:00"}


def test_connectivity_and_extensions(s):
    assert s.execute(text("select 1")).scalar() == 1
    assert s.execute(text("select count(*) from pg_extension where extname='vector'")).scalar() == 1
    assert pg.check_health()["status"] == "healthy"


def test_migrated_schema_has_no_binary_columns(s):
    n = s.execute(text("select count(*) from information_schema.columns where table_schema='public' and data_type in ('bytea','oid')")).scalar()
    assert n == 0
    assert s.execute(text("select version_num from alembic_version")).scalar() == "0002"


def test_patient_create_retrieve_update(s):
    pk, _ = make_case(s)
    p = repo.get_patient(pk, s)
    assert p["first_name"] == "Test" and p["dob"] == "1950-01-02" and p["insurance_plan"] == "Medicare Part B"
    repo.upsert_patient({"patient_id": pk, "last_name": "Changed"}, s)
    assert repo.get_patient(pk, s)["last_name"] == "Changed"
    assert repo.get_patient(pk, s)["first_name"] == "Test"  # unspecified fields preserved


def test_request_roundtrip_contract_shape_and_state_persisted(s):
    _, rk = make_case(s, state="TX")
    r = repo.get_request(rk, s)
    assert r["request_id"] == rk and r["state_code"] == "TX"
    assert r["requested_procedure_code"]["canonical_value"] == "E0601"
    assert r["diagnosis_code"][0]["canonical_value"] == "G4733"


def test_duplicate_request_rejected(s):
    pk, rk = make_case(s)
    with pytest.raises(repo.Conflict):
        repo.create_request({"authorization_id": rk, "patient_id": pk, "requested_service": {"code": "E0601"}}, s)


def test_request_requires_existing_patient_and_code(s):
    with pytest.raises(repo.NotFound):
        repo.create_request({"authorization_id": uid(), "patient_id": "NOPE", "requested_service": {"code": "E0601"}}, s)
    pk, _ = make_case(s)
    with pytest.raises(ValueError):
        repo.create_request({"authorization_id": uid(), "patient_id": pk, "requested_service": {"code": ""}}, s)


@pytest.mark.parametrize("disp", m.DISPOSITIONS)
def test_all_five_outcomes_persist(s, disp):
    _, rk = make_case(s)
    repo.save_decision(decision(rk, disp), s)
    assert repo.latest_decision(rk, s)["recommended_disposition"] == disp


def test_invalid_disposition_and_missing_human_review_rejected_by_db(s):
    _, rk = make_case(s)
    with pytest.raises(IntegrityError):
        with s.begin_nested():
            repo.save_decision(decision(rk, "AUTO_APPROVED"), s)
    r = s.scalar(m.AuthorizationRequest.__table__.select().where(m.AuthorizationRequest.request_key == rk).with_only_columns(m.AuthorizationRequest.id))
    with pytest.raises(IntegrityError):
        with s.begin_nested():
            s.add(m.AuthorizationDecision(decision_key=uid(), authorization_request_id=r, recommended_disposition="APPROVE",
                                          requires_human_review=False, certainty="LOW", result={}))
            s.flush()


def test_ai_analysis_persistence_records_unavailable_honestly(s):
    _, rk = make_case(s)
    repo.save_ai_analysis(rk, "EVALUATE", "UNAVAILABLE", error="LLM key not configured", session=s)
    a = repo.latest_ai_analysis(rk, "EVALUATE", s)
    assert a["status"] == "UNAVAILABLE" and "LLM" in a["error"]
    with pytest.raises(IntegrityError):
        with s.begin_nested():
            repo.save_ai_analysis(rk, "EVALUATE", "SUCCESS_ISH", session=s)


def test_evaluation_and_matches(s):
    _, rk = make_case(s)
    b = {"authorization_id": rk, "evaluation_id": uid("EV"), "summary": {"requirements_total": 2, "met": 1, "not_met": 1},
         "requirement_evaluations": [{"requirement_id": "R1", "status": "MET", "rationale": "ok"}, {"requirement_id": "R2", "status": "NOT_MET"}]}
    repo.save_evaluation(b, s)
    assert repo.latest_evaluation(rk, s)["evaluation_id"] == b["evaluation_id"]
    assert s.execute(text("select count(*) from evidence_matches em join evaluations e on e.id=em.evaluation_id where e.evaluation_key=:k"), {"k": b["evaluation_id"]}).scalar() == 2


def test_reviewer_action_audit_and_notification_are_linked(s):
    _, rk = make_case(s)
    repo.save_decision(decision(rk, "DENY"), s)
    a = repo.record_review_action(rk, "rev.1", "OVERRIDE_RECOMMENDATION", "Clinical judgement", "APPROVE", s)
    assert a["action"] == "OVERRIDE_RECOMMENDATION" and a["intended_disposition"] == "APPROVE"
    ev = repo.audit_events(rk, s)
    assert ev[-1]["event_type"] == "RECOMMENDATION_OVERRIDDEN" and ev[-1]["actor_id"] == "rev.1"
    assert "reason" not in ev[-1]["metadata"]  # free text rationale stays out of the audit log
    assert repo.review_history(rk, s)[0]["reviewer_id"] == "rev.1"
    assert any(n["authorization_id"] == rk for n in repo.list_notifications(500, s))


def test_review_requires_decision_and_reason_and_valid_action(s):
    _, rk = make_case(s)
    with pytest.raises(ValueError):
        repo.record_review_action(rk, "r", "ESCALATE", "why", None, s)  # no decision yet
    repo.save_decision(decision(rk), s)
    with pytest.raises(ValueError):
        repo.record_review_action(rk, "r", "ESCALATE", "   ", None, s)
    with pytest.raises(IntegrityError):
        with s.begin_nested():
            repo.record_review_action(rk, "r", "RUBBER_STAMP", "x", None, s)


def test_assignment_is_single_active_and_reassignable(s):
    _, rk = make_case(s)
    repo.assign_case(rk, "a", "admin", "first", s)
    repo.assign_case(rk, "b", "admin", None, s)
    mine = [x for x in repo.list_assignments(s) if x["authorization_id"] == rk]
    assert len(mine) == 1 and mine[0]["assignee_id"] == "b"
    assert repo.unassign_case(rk, "admin", s) is True
    assert not [x for x in repo.list_assignments(s) if x["authorization_id"] == rk]


def test_comments(s):
    _, rk = make_case(s)
    repo.add_comment(rk, "rev", "needs op note", s)
    assert repo.list_comments(rk, s)[0]["body"] == "needs op note"
    with pytest.raises(ValueError):
        repo.add_comment(rk, "rev", "  ", s)


def test_notification_read_marker_is_monotonic(s):
    r = uid("rev")
    a = repo.mark_notifications_read(r, "2026-12-10T00:00:00+00:00", s)
    b = repo.mark_notifications_read(r, "2026-12-01T00:00:00+00:00", s)
    assert a == b


def test_pagination_with_large_dataset(s):
    prefix = uid("BULK")
    for i in range(250):
        s.add(m.Patient(patient_key=f"{prefix}-{i:04d}", last_name=prefix, first_name=f"n{i}"))
    s.flush()
    total, page1 = repo.list_patients(q=prefix, limit=100, offset=0, session=s)
    _, page3 = repo.list_patients(q=prefix, limit=100, offset=200, session=s)
    assert total == 250 and len(page1) == 100 and len(page3) == 50
    assert len({p["patient_id"] for p in page1}) == 100


def test_cannot_delete_patient_with_requests(s):
    pk, _ = make_case(s)
    with pytest.raises(repo.Conflict):
        repo.delete_patient(pk, s)


def test_transaction_rollback_leaves_nothing():
    pk = uid("PT-RB")
    with pytest.raises(RuntimeError):
        with pg.session_scope() as sess:
            repo.upsert_patient({"patient_id": pk, "last_name": "x"}, sess)
            raise RuntimeError("boom")
    assert repo.get_patient(pk) is None


def test_pgvector_roundtrip_and_similarity_order(s):
    v = [0.0] * m.EMBEDDING_DIM
    a = list(v); a[0] = 1.0
    b = list(v); b[1] = 1.0
    for name, emb in (("near", a), ("far", b)):
        s.add(m.PolicyChunk(document_type="LCD", document_id="LTEST", document_version="1", section="s", chunk_order=0 if name == "near" else 1, text=name, embedding=emb))
    s.flush()
    rows = s.execute(text("select text from policy_chunks where document_id='LTEST' order by embedding <=> cast(:q as vector) limit 2"), {"q": str(a)}).all()
    assert [r[0] for r in rows] == ["near", "far"]


# ---- configuration / failure behaviour (no database needed)
def test_missing_configuration_is_reported_not_crashed(monkeypatch):
    monkeypatch.setattr(settings, "neon_database_url", "")
    pg.reset_engine_for_tests(None)
    with pytest.raises(pg.DatabaseNotConfigured):
        pg.get_engine()
    assert pg.check_health()["status"] == "unconfigured"


def test_connection_failure_is_reported_without_leaking_credentials(monkeypatch):
    monkeypatch.setattr(settings, "neon_database_url", "postgresql://u:supersecretpw@127.0.0.1:9/nodb?sslmode=require")
    pg.reset_engine_for_tests(None)
    h = pg.check_health()
    assert h["status"] == "unhealthy" and "supersecretpw" not in str(h)
    pg.reset_engine_for_tests(None)


def test_url_normalisation_enforces_tls():
    assert pg._sqlalchemy_url("postgres://u:p@h/db").startswith("postgresql+psycopg://")
    assert "sslmode=require" in pg._sqlalchemy_url("postgresql://u:p@h/db")
