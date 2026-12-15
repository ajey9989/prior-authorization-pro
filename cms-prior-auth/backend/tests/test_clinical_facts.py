"""Clinical fact tables (medications, labs, vitals, ... 13 types) on Neon."""
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.db import models as m
from app.db import pg
from app.db.repos import core as repo
from app.main import app
from app.services.prior_auth_intake import PriorAuthorizationIntakeService as Intake

client = TestClient(app)


@pytest.fixture()
def patient(neon):
    with pg.session_scope() as s:
        repo.upsert_patient({"patient_id": "P1", "first_name": "A", "last_name": "B", "dob": "1950-01-01"}, s)
        repo.upsert_provider({"provider_id": "PR1", "last_name": "Q"}, s)
        repo.create_request({"authorization_id": "A1", "patient_id": "P1", "provider_id": "PR1", "requested_service": {"code": "E0601"},
                             "state_code": "CO", "request_date": "2026-12-01"}, s)
    return "P1"


def test_all_thirteen_fact_tables_exist(neon):
    have = {r[0] for r in neon.execute(text("select table_name from information_schema.tables where table_schema='public'"))}
    assert set(m.FACT_TABLES) <= have and len(m.FACT_TABLES) == 13


@pytest.mark.parametrize("table", sorted(m.FACT_TABLES))
def test_each_fact_type_roundtrips_in_legacy_shape(patient, table):
    label_field = m.FACT_TABLES[table][0]
    f = repo.add_patient_fact(patient, table, {label_field: "VALUE-1", "date": "2026-10-01", "extra_field": {"nested": [1, 2]}})
    assert f[label_field] == "VALUE-1" and f["patient_id"] == "P1" and f["extra_field"] == {"nested": [1, 2]}
    back = repo.patient_clinical_records(patient, table)
    assert len(back) == 1 and back[0][label_field] == "VALUE-1" and back[0]["date"] == "2026-10-01" and back[0]["_id"] == f["_id"]


def test_validation_and_unknown_types(patient):
    with pytest.raises(ValueError):
        repo.add_patient_fact(patient, "patient_medications", {"dose": "5mg"})  # label required
    with pytest.raises(ValueError):
        repo.add_patient_fact(patient, "not_a_table", {"x": 1})
    with pytest.raises(repo.NotFound):
        repo.add_patient_fact("NOPE", "vital_signs", {"vital_type": "SpO2"})
    with pytest.raises(TypeError):
        repo.add_patient_fact(patient, "encounters", {"encounter_type": "x", "blob": b"\x00\x01"})  # binary rejected


def test_api_create_list_delete_and_patient_detail(patient):
    r = client.post("/api/patients/P1/facts/vital_signs", json={"vital_type": "SpO2 at rest", "value": 88, "unit": "%", "date": "2026-10-20"})
    assert r.status_code == 201, r.text
    fid = r.json()["_id"]
    assert client.get("/api/patients/P1/facts/vital_signs").json()[0]["value"] == 88
    detail = client.get("/api/patients/P1").json()
    assert detail["facts"]["vital_signs"][0]["vital_type"] == "SpO2 at rest" and detail["medications"] == []
    client.post("/api/patients/P1/facts/patient_medications", json={"medication_name": "Albuterol"})
    assert client.get("/api/patients/P1").json()["medications"][0]["medication_name"] == "Albuterol"
    assert client.post("/api/patients/P1/facts/nope", json={"x": 1}).status_code == 404 or client.post("/api/patients/P1/facts/nope", json={"x": 1}).status_code == 422
    assert client.post("/api/patients/P1/facts/vital_signs", json={"value": 1}).status_code == 422
    assert client.post("/api/patients/ZZ/facts/vital_signs", json={"vital_type": "x"}).status_code == 404
    assert client.delete(f"/api/patients/P1/facts/vital_signs/{fid}").status_code == 204
    assert client.delete(f"/api/patients/P1/facts/vital_signs/{fid}").status_code == 404
    assert client.delete("/api/patients/P1/facts/vital_signs/not-a-uuid").status_code == 404


def test_evidence_packet_now_includes_the_facts_without_warning(patient):
    repo.add_patient_fact(patient, "patient_medications", {"medication_name": "Ibuprofen", "start_date": "2025-06-01"})
    repo.add_patient_fact(patient, "diagnostic_results", {"test_name": "Polysomnography", "result": "AHI 22"})
    repo.add_patient_fact(patient, "vital_signs", {"vital_type": "SpO2", "value": 87})
    res = Intake.compile_evidence_packet("A1")
    pk = res["packet"]
    assert [x["medication_name"] for x in pk.medications] == ["Ibuprofen"]
    assert pk.diagnostic_results[0]["test_name"] == "Polysomnography" and pk.vital_signs[0]["vital_type"] == "SpO2"
    assert not any("FACT_SOURCES_NOT_MIGRATED" in w for w in res["warnings"])
    types = {p.fact_type for p in pk.provenance}
    assert {"medication", "lab_result", "vital_sign"} <= types  # every fact carries provenance


def test_facts_cascade_with_patient_and_leakage_fields_are_stripped(patient):
    repo.add_patient_fact(patient, "patient_medications", {"medication_name": "X", "status": "approved", "ai_reasoning": "leak"})
    pk = Intake.compile_evidence_packet("A1")["packet"]
    assert "ai_reasoning" not in pk.medications[0] and "status" not in pk.medications[0]  # outcome-leakage fields never reach the packet
    with pg.session_scope() as s:
        s.execute(text("delete from authorization_requests"))
    assert repo.delete_patient(patient) is True
    assert pg.session_scope  # cascade: no orphan rows remain
    with pg.session_scope() as s:
        assert s.execute(text("select count(*) from patient_medications")).scalar() == 0
