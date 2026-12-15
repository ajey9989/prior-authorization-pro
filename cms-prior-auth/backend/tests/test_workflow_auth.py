"""Auth, assignment, notification read-state (Neon, rolled back) and HCPCS lookup (mongomock) tests."""
import json

import mongomock
import pytest
from fastapi.testclient import TestClient

from app.core import auth
from app.core.config import settings
from app.db.connection import db_connection
from app.db import models as m
from app.db import pg
from app.db.repos import core as repo
from app.main import app

client = TestClient(app)


@pytest.fixture
def mdb(monkeypatch):
    database = mongomock.MongoClient()["wf_test"]
    monkeypatch.setattr(db_connection, "db", database)
    monkeypatch.setattr(db_connection, "client", object())
    return database


@pytest.fixture
def case(neon):
    with pg.session_scope() as s:
        repo.upsert_patient({"patient_id": "P1", "first_name": "A", "last_name": "B"}, s)
        repo.create_request({"authorization_id": "A1", "patient_id": "P1", "requested_service": {"code": "E0601"}}, s)


@pytest.fixture
def secured(monkeypatch):
    users = [
        {"id": "rev", "name": "Rev", "role": "REVIEWER", "password_hash": auth.hash_password("correct-horse-1", 1000)},
        {"id": "view", "name": "View", "role": "VIEWER", "password_hash": auth.hash_password("correct-horse-2", 1000)},
        {"id": "boss", "name": "Boss", "role": "ADMIN", "password_hash": auth.hash_password("correct-horse-3", 1000)},
    ]
    monkeypatch.setattr(settings, "auth_enabled", "true")
    monkeypatch.setattr(settings, "auth_secret", "unit-test-secret-0123456789")
    monkeypatch.setattr(settings, "auth_users", json.dumps(users))
    auth._failures.clear()


def tok(uid, pw):
    r = client.post("/api/auth/login", json={"user_id": uid, "password": pw})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def test_auth_disabled_by_default(case):
    assert client.get("/api/auth/config").json()["enabled"] is False
    assert client.get("/api/notifications").status_code == 200


def test_password_hash_roundtrip_and_token_tamper():
    h = auth.hash_password("pw-123456789", 1000)
    assert auth.verify_password("pw-123456789", h) and not auth.verify_password("nope", h)


def test_requires_token_and_rejects_tampering(case, secured):
    assert client.get("/api/notifications").status_code == 401
    assert client.get("/health").status_code == 200  # open
    h = tok("rev", "correct-horse-1")
    assert client.get("/api/notifications", headers=h).status_code == 200
    bad = {"Authorization": h["Authorization"][:-3] + "abc"}
    assert client.get("/api/notifications", headers=bad).status_code == 401


def test_expired_token_rejected(secured):
    t = auth.issue_token({"id": "rev", "role": "REVIEWER"}, now=1_000_000)
    assert auth.verify_token(t) is None


def test_login_failure_and_lockout(secured):
    for _ in range(5):
        assert client.post("/api/auth/login", json={"user_id": "rev", "password": "wrong"}).status_code == 401
    assert client.post("/api/auth/login", json={"user_id": "rev", "password": "correct-horse-1"}).status_code == 429


def test_viewer_is_read_only_server_side(case, secured):
    v = tok("view", "correct-horse-2")
    assert client.put("/api/review/cases/A1/assignment", params={"assignee_id": "view"}, headers=v).status_code == 403
    assert client.post("/api/prior-auth/A1/evaluate", headers=v).status_code == 403
    assert client.get("/api/patients", headers=v).status_code == 200


def test_identity_comes_from_token_not_client(case, secured):
    h = tok("rev", "correct-horse-1")
    r = client.put("/api/review/cases/A1/assignment", params={"assignee_id": "rev", "assigned_by": "someone_else"}, headers=h)
    assert r.status_code == 200 and r.json()["assigned_by"] == "rev"
    assert [e["actor_id"] for e in repo.audit_events("A1") if e["event_type"] == "CASE_ASSIGNED"] == ["rev"]


def test_reviewer_cannot_assign_to_others_but_admin_can(case, secured):
    assert client.put("/api/review/cases/A1/assignment", params={"assignee_id": "other"}, headers=tok("rev", "correct-horse-1")).status_code == 403
    r = client.put("/api/review/cases/A1/assignment", params={"assignee_id": "rev", "note": "Take this"}, headers=tok("boss", "correct-horse-3"))
    assert r.status_code == 200 and r.json()["assignee_id"] == "rev"


def test_assignment_lifecycle(case):
    assert client.put("/api/review/cases/NOPE/assignment", params={"assignee_id": "r1"}).status_code == 404
    assert client.put("/api/review/cases/A1/assignment", params={"assignee_id": "bad id!"}).status_code == 422
    assert client.put("/api/review/cases/A1/assignment", params={"assignee_id": "r1", "note": "urgent"}).status_code == 200
    assert [a["assignee_id"] for a in client.get("/api/review/assignments").json()] == ["r1"]
    assert client.delete("/api/review/cases/A1/assignment").status_code == 200
    assert client.get("/api/review/assignments").json() == []
    assert client.delete("/api/review/cases/A1/assignment").status_code == 404
    assert {e["event_type"] for e in repo.audit_events("A1")} == {"CASE_ASSIGNED", "CASE_UNASSIGNED"}


def test_notification_read_state_is_persistent_and_monotonic(case):
    assert client.get("/api/notifications/read-state", params={"reviewer_id": "r1"}).json()["read_up_to"] == ""
    client.post("/api/notifications/read", params={"reviewer_id": "r1", "up_to": "2026-02-01T00:00:00+00:00"})
    client.post("/api/notifications/read", params={"reviewer_id": "r1", "up_to": "2026-01-01T00:00:00+00:00"})  # older: ignored
    assert client.get("/api/notifications/read-state", params={"reviewer_id": "r1"}).json()["read_up_to"] == "2026-02-01T00:00:00+00:00"
    assert client.get("/api/notifications/read-state", params={"reviewer_id": "r2"}).json()["read_up_to"] == ""


def test_hcpcs_lookup(mdb):
    mdb["lcd_hcpcs"].insert_many([{"hcpcs_code": {"canonical_value": "E0601"}}, {"hcpcs_code": {"canonical_value": "E0601"}}, {"hcpcs_code": {"canonical_value": "97110"}}])
    r = client.get("/api/codes/hcpcs", params={"q": "e06"}).json()
    assert r == [{"code": "E0601", "policy_references": 2}]
    assert client.get("/api/codes/hcpcs", params={"q": ".*"}).json() == []
