"""Neon-only behaviour: reference store, in-memory document intake, decision guards, no binary storage."""
import io
import json

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.db import models as m
from app.db import pg
from app.db.repos import core as repo
from app.main import app
from app.services.decision_engine import PriorAuthorizationDecisionService as D

client = TestClient(app)


# ---------------- reference store (query translation)
def test_ref_store_query_operators(ref):
    c = ref["lcd_hcpcs"]
    c.bulk_upsert([{"hcpcs_code": {"canonical_value": "E0601"}, "lcd_id_numeric": "1", "n": 5},
                   {"hcpcs_code": {"canonical_value": "97110"}, "lcd_id_numeric": "2", "n": 9},
                   {"hcpcs_code": {"canonical_value": "E0601"}, "lcd_id_numeric": "1", "n": 5}], ["lcd_id_numeric", "hcpcs_code.canonical_value"])
    assert c.count_documents({}) == 2  # idempotent key
    assert c.count_documents({"hcpcs_code.canonical_value": "E0601"}) == 1
    assert c.count_documents({"lcd_id_numeric": {"$in": ["1", "2", "3"]}}) == 2
    assert c.count_documents({"n": {"$gte": 6}}) == 1
    assert c.count_documents({"$or": [{"n": 5}, {"lcd_id_numeric": "2"}]}) == 2
    assert c.count_documents({"lcd_id_numeric": {"$nin": ["1"]}}) == 1
    assert c.count_documents({"missing": {"$exists": False}}) == 2
    assert sorted(c.distinct("hcpcs_code.canonical_value")) == ["97110", "E0601"]
    assert [d["n"] for d in c.find({}, sort=[("n", -1)])] == [9, 5]
    assert c.find_one({"hcpcs_code.canonical_value": "nothing"}) is None


def test_ref_store_is_injection_safe(ref):
    c = ref["lcd_hcpcs"]
    c.insert_one({"hcpcs_code": {"canonical_value": "E0601"}})
    assert c.count_documents({"hcpcs_code.canonical_value": "x' OR '1'='1"}) == 0
    with pytest.raises(ValueError):
        c.count_documents({"a'); DROP TABLE ref_documents;--": 1})
    with pytest.raises(ValueError):
        ref["bad name; drop"]
    with pytest.raises(ValueError):
        c.count_documents({"$where": "1"})
    assert c.count_documents({}) == 1


def test_policy_endpoint_filters_by_hcpcs_from_neon(ref):
    ref["lcds"].insert_one({"lcd_id": {"canonical_value": "33718", "display_value": "L33718"}, "display_id": "L33718", "lcd_version": "52", "title": "PAP Devices"})
    ref["lcds"].insert_one({"lcd_id": {"canonical_value": "1", "display_value": "L1"}, "display_id": "L1", "title": "Unrelated"})
    ref["lcd_hcpcs"].insert_one({"lcd_id_numeric": "33718", "hcpcs_code": {"canonical_value": "E0601"}})
    items = client.get("/api/policies", params={"hcpcs": "e0601"}).json()["items"]
    assert [i["id"] for i in items] == ["L33718"]


# ---------------- decisions: unavailable evaluation can never approve
def _bundle(**kw):
    b = {"authorization_id": "A", "evaluation_id": "E", "requirement_evaluations": [], "coding_validations": [{"validator": "X", "status": "PASS", "reason": "ok"}],
         "administrative_validations": [], "warnings": [], "missing_information": [], "provenance": {}}
    b.update(kw)
    return b


def test_no_requirements_evaluated_is_not_an_approval(neon):
    from app.db.repos import core as r
    with pg.session_scope() as s:
        r.upsert_patient({"patient_id": "P", "last_name": "x"}, s)
        r.create_request({"authorization_id": "A", "patient_id": "P", "requested_service": {"code": "E0601"}}, s)
        r.save_evaluation({"authorization_id": "A", "evaluation_id": "E", "summary": {}}, s)
    out = D.generate_decision(_bundle())
    assert out["recommended_disposition"] == "NURSE_REVIEW" and "PA_REQUIREMENTS_NOT_EVALUATED" in out["reason_codes"]
    assert out["requires_human_review"] is True


def test_semantic_search_unavailable_blocks_approval_even_with_met_requirements(neon):
    from app.db.repos import core as r
    with pg.session_scope() as s:
        r.upsert_patient({"patient_id": "P", "last_name": "x"}, s)
        r.create_request({"authorization_id": "A", "patient_id": "P", "requested_service": {"code": "E0601"}}, s)
        r.save_evaluation({"authorization_id": "A", "evaluation_id": "E", "summary": {}}, s)
    met = {"requirement_id": "R", "status": "MET", "policy_requirement": {"policy_role": "CONTROLLING", "requirement_text": "t", "mandatory": True},
           "rationale": "r", "policy_citation": "LCD:L1:v1:s:chunk_00", "matching_evidence": [], "patient_provenance": []}
    out = D.generate_decision(_bundle(requirement_evaluations=[met], warnings=["SEMANTIC_SEARCH_UNAVAILABLE: x"]))
    assert out["recommended_disposition"] != "APPROVE"


# ---------------- documents: parsed in memory, nothing stored as a file
def _pdf_bytes(text_: str) -> bytes:
    # minimal valid single-page PDF with extractable text
    objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
            None, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    stream = f"BT /F1 12 Tf 72 700 Td ({text_}) Tj ET"
    objs[3] = f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream"
    out, offsets = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n{o}\nendobj\n".encode()
    xref = len(out)
    out += f"xref\n0 {len(objs)+1}\n0000000000 65535 f \n".encode() + b"".join(f"{o:010d} 00000 n \n".encode() for o in offsets)
    out += f"trailer\n<< /Size {len(objs)+1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF".encode()
    return out


def test_upload_is_parsed_in_memory_and_only_text_is_stored(neon):
    import os, tempfile
    uploads = os.path.join(os.path.dirname(__file__), "..", "data", "uploads")
    before = set(os.listdir(uploads)) if os.path.isdir(uploads) else set()
    tmp_before = set(os.listdir(tempfile.gettempdir()))
    content = _pdf_bytes("Patient has obstructive sleep apnea")
    r = client.post("/api/documents/upload", files={"file": ("note.pdf", content, "application/pdf")})
    assert r.status_code == 200, r.text
    meta = r.json()
    assert meta["file_type"] == "pdf" and meta["page_count"] == 1 and "stored_filename" not in meta
    assert (set(os.listdir(uploads)) if os.path.isdir(uploads) else set()) == before  # nothing written to disk
    with pg.session_scope() as s:
        row = s.execute(text("select parsed_pages::text, content_sha256 from patient_documents where document_key=:k"), {"k": meta["document_id"]}).one()
    assert "obstructive sleep apnea" in row[0] and len(row[1]) == 64  # extracted text + fingerprint only
    assert "%PDF" not in row[0]


def test_upload_rejects_bad_files(neon):
    assert client.post("/api/documents/upload", files={"file": ("x.exe", b"MZ", "application/octet-stream")}).status_code == 400
    assert client.post("/api/documents/upload", files={"file": ("x.pdf", b"", "application/pdf")}).status_code == 400
    assert client.post("/api/documents/upload", files={"file": ("x.pdf", b"not a pdf", "application/pdf")}).status_code == 400


def test_document_extraction_confirm_lock_and_attach(neon, monkeypatch):
    from app.models.document import ExtractedClinicalDocument
    from app.services.document_extractor import ClinicalDocumentExtractor
    with pg.session_scope() as s:
        repo.upsert_patient({"patient_id": "P1", "last_name": "x"}, s)
        repo.create_request({"authorization_id": "A1", "patient_id": "P1", "requested_service": {"code": "E0601"}}, s)
    up = client.post("/api/documents/upload", files={"file": ("n.txt", b"Patient: Jane Doe\nDx G47.33 CPAP E0601", "text/plain")}).json()
    did = up["document_id"]
    monkeypatch.setattr(ClinicalDocumentExtractor, "extract_document",
                        staticmethod(lambda parsed: ExtractedClinicalDocument(document_id=parsed["document_id"], clinical_indication="OSA")))
    ex = client.post(f"/api/documents/{did}/extract").json()
    assert ex["status"] == "DRAFT_EXTRACTION"
    ed = client.patch(f"/api/documents/{did}/extraction", json={"clinical_indication": "OSA, severe"}, params={"reviewer_id": "rev"}).json()
    assert ed["version"] == 2 and ed["edit_history"][0]["reviewer_id"] == "rev"
    assert client.post(f"/api/documents/{did}/confirm").json()["extraction_status"] == "CONFIRMED"
    assert client.patch(f"/api/documents/{did}/extraction", json={"clinical_indication": "tamper"}).status_code == 409
    assert client.post("/api/prior-auth/A1/documents", params={"document_id": did}).status_code == 200
    assert client.get(f"/api/documents/{did}").json()["authorization_id"] == "A1"
    assert client.post("/api/prior-auth/NOPE/documents", params={"document_id": did}).status_code == 404


def test_no_binary_or_file_columns_exist_in_neon(neon):
    n = neon.execute(text("select count(*) from information_schema.columns where table_schema='public' and data_type in ('bytea','oid')")).scalar()
    assert n == 0
    assert neon.execute(text("select count(*) from pg_largeobject_metadata")).scalar() == 0


def test_database_not_configured_returns_503(monkeypatch):
    from app.core.config import settings
    monkeypatch.setattr(settings, "neon_database_url", "")
    pg.reset_engine_for_tests(None)
    try:
        assert client.get("/api/patients").status_code == 503
        assert client.get("/health/db").json()["status"] == "unconfigured"
    finally:
        pg.reset_engine_for_tests(None)
