"""Document metadata + extraction persistence (Neon). Files are never stored: only metadata, parsed text and
structured extracted facts."""
from __future__ import annotations

from typing import Any, Dict, Optional

from sqlalchemy import select, update as sa_update
from sqlalchemy.orm import Session

from app.db import models as m
from app.db.repos.core import NotFound, _iso, _scope, _req_row, jsonable


def _doc_dict(d: m.PatientDocument, s: Session, with_pages: bool = False) -> Dict[str, Any]:
    req_key = s.scalar(select(m.AuthorizationRequest.request_key).where(m.AuthorizationRequest.id == d.authorization_request_id)) if d.authorization_request_id else None
    pat_key = s.scalar(select(m.Patient.patient_key).where(m.Patient.id == d.patient_id)) if d.patient_id else None
    out = {"document_id": d.document_key, "authorization_id": req_key, "patient_id": pat_key, "filename": d.filename, "file_type": d.file_type,
           "mime_type": d.mime_type, "upload_status": d.upload_status, "extraction_status": d.extraction_status, "page_count": d.page_count,
           "created_at": _iso(d.created_at), "source_type": d.source_type, "warnings": d.warnings or []}
    if with_pages:
        out["parsed_pages"] = d.parsed_pages or []
        out["parser"] = d.parser
    return out


def create_document(meta: Dict[str, Any], parsed_pages: list, warnings: list, parser: str, sha256: Optional[str] = None,
                    session: Optional[Session] = None) -> Dict[str, Any]:
    with _scope(session) as s:
        d = m.PatientDocument(document_key=meta["document_id"], filename=meta["filename"], file_type=meta["file_type"],
                              mime_type=meta.get("mime_type") or "application/octet-stream", page_count=len(parsed_pages),
                              upload_status="UPLOADED", extraction_status="PENDING", warnings=jsonable(warnings),
                              parsed_pages=jsonable(parsed_pages), parser=parser, content_sha256=sha256)
        s.add(d)
        s.flush()
        return _doc_dict(d, s)


def get_document(key: str, with_pages: bool = False, session: Optional[Session] = None) -> Optional[Dict[str, Any]]:
    with _scope(session) as s:
        d = s.scalar(select(m.PatientDocument).where(m.PatientDocument.document_key == key))
        return _doc_dict(d, s, with_pages) if d else None


def update_document(key: str, session: Optional[Session] = None, **fields: Any) -> None:
    """Accepts upload_status, extraction_status, page_count, warnings, authorization_id (request key), patient_id (patient key)."""
    with _scope(session) as s:
        d = s.scalar(select(m.PatientDocument).where(m.PatientDocument.document_key == key))
        if d is None:
            raise NotFound(key)
        if "authorization_id" in fields:
            d.authorization_request_id = _req_row(s, fields.pop("authorization_id")).id
        if "patient_id" in fields:
            pid = fields.pop("patient_id")
            d.patient_id = s.scalar(select(m.Patient.id).where(m.Patient.patient_key == pid)) if pid else None
        for k, v in fields.items():
            setattr(d, k, jsonable(v) if k == "warnings" else v)


def confirmed_documents_for(request_key: str, session: Optional[Session] = None) -> list:
    with _scope(session) as s:
        r = s.scalar(select(m.AuthorizationRequest).where(m.AuthorizationRequest.request_key == request_key))
        if not r:
            return []
        return [_doc_dict(d, s) for d in s.scalars(select(m.PatientDocument).where(m.PatientDocument.authorization_request_id == r.id, m.PatientDocument.upload_status == "CONFIRMED"))]


def get_extraction(doc_key: str, session: Optional[Session] = None) -> Optional[Dict[str, Any]]:
    with _scope(session) as s:
        e = s.scalar(select(m.DocumentExtraction).join(m.PatientDocument, m.PatientDocument.id == m.DocumentExtraction.document_id)
                     .where(m.PatientDocument.document_key == doc_key).order_by(m.DocumentExtraction.version.desc()).limit(1))
        return e.extracted if e else None


def save_extraction(doc_key: str, extracted: Dict[str, Any], replace: bool = False, session: Optional[Session] = None) -> Dict[str, Any]:
    extracted = jsonable(extracted)
    with _scope(session) as s:
        d = s.scalar(select(m.PatientDocument).where(m.PatientDocument.document_key == doc_key))
        if d is None:
            raise NotFound(doc_key)
        cur = s.scalar(select(m.DocumentExtraction).where(m.DocumentExtraction.document_id == d.id).order_by(m.DocumentExtraction.version.desc()).limit(1))
        if cur is not None and replace:
            s.delete(cur)
            s.flush()
            cur = None
        if cur is None:
            s.add(m.DocumentExtraction(document_id=d.id, version=int(extracted.get("version", 1)), status=extracted.get("status", "DRAFT_EXTRACTION"), extracted=extracted))
        else:
            cur.extracted = {**cur.extracted, **extracted}
            cur.version = int(cur.extracted.get("version", cur.version))
            cur.status = cur.extracted.get("status", cur.status)
        s.flush()
        return get_extraction(doc_key, s)  # type: ignore[return-value]
