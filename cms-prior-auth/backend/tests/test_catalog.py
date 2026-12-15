"""Catalog / analytics / notification endpoint tests.

Patients, providers, analytics, notifications run against the real Neon database inside a rolled-back
transaction (see conftest.neon). The CMS policy corpus still lives in MongoDB, so /api/policies uses mongomock.
"""
import mongomock
import pytest
from fastapi.testclient import TestClient

from app.db.connection import db_connection
from app.main import app

client = TestClient(app)


@pytest.fixture
def mdb(monkeypatch):
    database = mongomock.MongoClient()["catalog_test"]
    monkeypatch.setattr(db_connection, "db", database)
    monkeypatch.setattr(db_connection, "client", object())
    return database


from datetime import datetime, timezone

from app.db import models as m
from app.db import pg
from app.db.repos import core as repo


def seed(_conn=None):
    with pg.session_scope() as s:
        repo.upsert_patient({"patient_id": "P1", "first_name": "Ada", "last_name": "Lovelace", "gender": "female", "insurance_plan": "Medicare A", "member_id": "M1"}, s)
        repo.upsert_patient({"patient_id": "P2", "first_name": "Alan", "last_name": "Turing", "gender": "male", "insurance_plan": "Medicare B", "member_id": "M2"}, s)
        repo.add_patient_condition("P1", "M17.11", session=s)
        repo.upsert_provider({"provider_id": "PR1", "first_name": "Grace", "last_name": "Hopper", "specialty": "Pulm"}, s)
        for rid, pid, d, code in (("A1", "P1", "2026-01-10", "E0601"), ("A2", "P1", "2026-02-03", "E0601"), ("A3", "P2", "2026-02-04", "97110")):
            repo.create_request({"authorization_id": rid, "patient_id": pid, "requested_service": {"code": code}, "request_date": d}, s)
        repo.save_decision({"decision_id": "D1", "evaluation_id": "EV1", "authorization_id": "A1", "recommended_disposition": "APPROVE", "decision_certainty": "HIGH",
                            "created_at": "2026-01-10T10:00:00+00:00", "policy_citations": ["LCD:L33942:v50:x"]}, s)
        repo.save_decision({"decision_id": "D2", "evaluation_id": "EV2", "authorization_id": "A2", "recommended_disposition": "PEND", "decision_certainty": "LOW",
                            "created_at": "2026-02-03T10:00:00+00:00", "policy_citations": []}, s)
        repo.save_evaluation({"authorization_id": "A1", "evaluation_id": "EV1", "summary": {"requirements_total": 4, "met": 3}}, s)
        s.flush()
        # audit rows with controlled timestamps (the repo stamps "now")
        rid = s.scalar(m.AuthorizationRequest.__table__.select().with_only_columns(m.AuthorizationRequest.id).where(m.AuthorizationRequest.request_key == "A1"))
        for key, et, actor, atype, ts in (("E1", "POLICY_ROUTED", "system", "SYSTEM", "2026-01-10T09:00:00+00:00"),
                                          ("E2", "RECOMMENDATION_OVERRIDDEN", "rev1", "REVIEWER", "2026-01-11T09:00:00+00:00")):
            ev = m.AuditLog(event_key=key, authorization_request_id=rid, authorization_key="A1", event_type=et, actor_id=actor, actor_type=atype,
                            event_metadata={}, created_at=datetime.fromisoformat(ts))
            s.add(ev)
            s.flush()
            s.add(m.Notification(audit_log_id=ev.id, category=et, authorization_key="A1", title=et.title(), created_at=datetime.fromisoformat(ts)))
        s.add(m.ReviewerAction(review_key="R1", authorization_request_id=rid, reviewer_id="rev1", action="OVERRIDE_RECOMMENDATION", reason="x",
                               created_at=datetime.fromisoformat("2026-01-11T09:00:00+00:00")))


def seed_policies(db):
    db["ncds"].insert_one({"ncd_id": {"canonical_value": "NCD1"}, "document_display_id": "240.2", "document_version": "1", "title": "Home Oxygen", "effective_date": "2020-01-01"})
    db["lcds"].insert_one({"lcd_id": {"canonical_value": "33942"}, "display_id": "L33942", "lcd_version": "50", "title": "Positive Airway Pressure", "effective_date": "2022-01-01", "source_files": ["a.csv"]})
    db["lcd_hcpcs"].insert_one({"lcd_id_numeric": "33942", "hcpcs_code": "E0601"})


def test_patients_search_and_pagination(neon):
    seed()
    r = client.get("/api/patients", params={"q": "ada"})
    assert r.status_code == 200
    body = r.json()
    assert body["total"] == 1 and body["items"][0]["authorization_count"] == 2
    assert client.get("/api/patients", params={"limit": 1, "skip": 1}).json()["items"][0]["patient_id"] == "P2"
    assert client.get("/api/patients", params={"limit": 0}).status_code == 422
    assert client.get("/api/patients", params={"q": "M2"}).json()["total"] == 1  # member id search
    assert client.get("/api/patients/filters").json()["insurance_plans"] == ["Medicare A", "Medicare B"]


def test_patient_search_treats_input_as_literal(neon):
    seed()
    assert client.get("/api/patients", params={"q": "'; DROP TABLE patients;--"}).json()["total"] == 0
    assert client.get("/api/patients").json()["total"] == 2  # table intact


def test_patient_detail_crud_and_404(neon):
    seed()
    d = client.get("/api/patients/P1").json()
    assert d["patient"]["patient_id"] == "P1" and len(d["conditions"]) == 1
    assert {r["current_recommendation"] for r in d["authorization_requests"]} == {"APPROVE", "PEND"}
    assert client.get("/api/patients/NOPE").status_code == 404
    assert client.post("/api/patients", json={"patient_id": "P9", "first_name": "New"}).status_code == 201
    assert client.post("/api/patients", json={"patient_id": "P9"}).status_code == 409
    assert client.put("/api/patients/P9", json={"last_name": "Person"}).json()["last_name"] == "Person"
    assert client.delete("/api/patients/P9").status_code == 204
    assert client.delete("/api/patients/P1").status_code == 409  # has requests


def test_providers_search_and_management(neon):
    seed()
    p = client.get("/api/providers", params={"q": "hopper"}).json()
    assert len(p) == 1 and set(p[0]) == {"provider_id", "first_name", "last_name", "specialty", "facility_name", "network_status", "npi"}
    assert client.post("/api/providers", json={"provider_id": "PR2", "last_name": "Curie", "npi": "1234567890"}).status_code == 201


def test_policy_search_and_hcpcs_filter(mdb):
    seed_policies(mdb)
    assert client.get("/api/policies", params={"q": "oxygen"}).json()["items"][0]["doc_type"] == "NCD"
    hit = client.get("/api/policies", params={"hcpcs": "e0601"}).json()["items"]
    assert [i["id"] for i in hit] == ["L33942"]
    assert client.get("/api/policies", params={"hcpcs": "ZZZZZ"}).json()["items"] == []


def test_analytics_is_computed_from_records(neon):
    seed(neon)
    a = client.get("/api/analytics/summary").json()
    assert a["total_requests"] == 3 and a["awaiting_intake"] == 1
    assert a["decision_distribution"]["APPROVE"] == 1 and a["decision_distribution"]["PEND"] == 1
    assert a["evidence_completeness"] == 0.75
    assert a["avg_processing_seconds"] == 3600.0 and a["processing_samples"] == 1
    assert a["reviewer_workload"] == [{"reviewer_id": "rev1", "actions": 1}]
    assert a["pending_review_ids"] == ["A2"]
    assert [t["period"] for t in a["trend_monthly"]] == ["2026-01", "2026-02"]
    assert a["trend_weekly"]


def test_analytics_date_filter_and_empty(neon):
    seed(neon)
    a = client.get("/api/analytics/summary", params={"date_from": "2026-02-01"}).json()
    assert a["total_requests"] == 2
    with pg.session_scope() as s:
        s.execute(m.AuthorizationRequest.__table__.delete())
    empty = client.get("/api/analytics/summary").json()
    assert empty["total_requests"] == 0 and empty["evidence_completeness"] is None and empty["avg_processing_seconds"] is None


def test_notifications_derived_from_audit_log(neon):
    seed(neon)
    n = client.get("/api/notifications").json()
    assert n[0]["event_type"] == "RECOMMENDATION_OVERRIDDEN" and n[0]["severity"] == "warning"
    assert all("_id" not in x for x in n)


def test_create_request_persists_state_code(neon):
    seed()
    payload = {
        "authorization_id": "NEW1", "patient_id": "P1", "provider_id": "PR1", "requested_service": {"code": "E0601"},
        "diagnosis_codes": ["G47.33"], "request_date": "2026-03-01", "clinical_indication": "OSA", "state_code": "CO",
    }
    r = client.post("/api/prior-auth", json=payload)
    assert r.status_code == 200
    assert client.get("/api/prior-auth/NEW1").json()["state_code"] == "CO"
    assert client.post("/api/prior-auth", json=payload).status_code == 400
    assert client.post("/api/prior-auth", json={**payload, "authorization_id": "NEW2", "patient_id": "NOPE"}).status_code == 404
