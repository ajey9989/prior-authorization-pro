"""Clinical document intake.

Uploaded files are validated and parsed IN MEMORY, then discarded. Neon stores only document metadata, the extracted
clinical text (``parsed_pages``) and structured extracted facts, never the file bytes.
"""
import hashlib
import os
import uuid
from datetime import datetime, timezone
from typing import Dict, Any, Optional
from fastapi import APIRouter, UploadFile, File, HTTPException, Query, Body
from app.core.config import settings
from app.db.repos import core as repo
from app.db.repos import documents as docrepo
from app.services.document_parser import PdfClinicalDocumentParser, DocxClinicalDocumentParser, TextClinicalDocumentParser
from app.services.document_extractor import ClinicalDocumentExtractor
from app.services.audit import AuditLogService
from app.services.document_evaluation import DocumentPriorAuthEvaluationService

router = APIRouter(tags=["documents"])

MAGIC = {"pdf": b"%PDF", "docx": b"PK"}  # basic content sniffing; text has no magic


def sanitize_filename(filename: str) -> str:
    """Sanitizes filename to prevent directory traversal and strip unsafe characters."""
    filename = os.path.basename(filename or "")
    return "".join(c for c in filename if c.isalnum() or c in "._-").strip()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _parser_for(file_type: str):
    return {"pdf": PdfClinicalDocumentParser, "docx": DocxClinicalDocumentParser}.get(file_type, TextClinicalDocumentParser)()


@router.post("/api/documents/upload", response_model=Dict[str, Any])
def upload_document(file: UploadFile = File(...)):
    """Validates and parses an uploaded clinical document (PDF, DOCX, TXT) in memory. The file is not stored."""
    filename = sanitize_filename(file.filename)
    ext = filename.split(".")[-1].lower() if "." in filename else ""
    if ext not in settings.allowed_document_types.split(","):
        raise HTTPException(status_code=400, detail=f"File extension '.{ext}' is not supported.")

    max_bytes = settings.max_upload_mb * 1024 * 1024
    content = file.file.read(max_bytes + 1)
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(content) > max_bytes:
        raise HTTPException(status_code=400, detail=f"File size exceeds maximum threshold of {settings.max_upload_mb} MB.")
    if ext in MAGIC and not content.startswith(MAGIC[ext]):
        raise HTTPException(status_code=400, detail=f"File content does not look like a valid .{ext} document.")

    doc_id = f"DOC-{str(uuid.uuid4())[:8].upper()}"
    parsed = _parser_for(ext).parse(content, doc_id)  # in memory
    sha = hashlib.sha256(content).hexdigest()
    del content  # nothing is written to disk or to the database

    meta = docrepo.create_document(
        {"document_id": doc_id, "filename": filename, "file_type": ext, "mime_type": file.content_type},
        parsed_pages=parsed["pages"], warnings=parsed.get("warnings", []), parser=parsed.get("parser", ""), sha256=sha)
    AuditLogService.log_event(authorization_id="SYSTEM", event_type="DOCUMENT_UPLOADED", actor_id="system", actor_type="SYSTEM",
                              metadata={"document_id": doc_id, "filename": filename, "pages": meta["page_count"]})
    return meta


@router.get("/api/documents/{document_id}", response_model=Dict[str, Any])
def get_document_metadata(document_id: str):
    """Retrieves patient document upload metadata."""
    doc = docrepo.get_document(document_id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document record not found.")
    return doc


@router.post("/api/documents/{document_id}/extract", response_model=Dict[str, Any])
def extract_document_facts(document_id: str):
    """Runs structured LLM extraction over the text parsed at upload time."""
    doc = docrepo.get_document(document_id, with_pages=True)
    if not doc:
        raise HTTPException(status_code=404, detail="Document record not found.")
    pages = doc.get("parsed_pages") or []
    if not pages:
        raise HTTPException(status_code=422, detail="No text could be parsed from this document (it may be scanned or unreadable).")
    parsed_res = {"document_id": document_id, "pages": pages, "full_text": "\n\n".join(p.get("text", "") for p in pages),
                  "parser": doc.get("parser") or "", "ocr_used": False, "warnings": doc.get("warnings", [])}

    docrepo.update_document(document_id, upload_status="PARSED", page_count=len(pages))
    AuditLogService.log_event(authorization_id="SYSTEM", event_type="DOCUMENT_PARSED", actor_id="system", actor_type="SYSTEM",
                              metadata={"document_id": document_id, "pages": len(pages), "parser": parsed_res["parser"]})
    try:
        extracted_doc = ClinicalDocumentExtractor.extract_document(parsed_res)
    except Exception as e:
        docrepo.update_document(document_id, upload_status="EXTRACTION_FAILED")
        raise HTTPException(status_code=522, detail=f"LLM Clinical Extraction execution failed: {str(e)}")

    extracted = docrepo.save_extraction(document_id, extracted_doc.model_dump(), replace=True)
    docrepo.update_document(document_id, upload_status="REVIEW_REQUIRED", extraction_status="COMPLETED")
    AuditLogService.log_event(authorization_id="SYSTEM", event_type="DOCUMENT_EXTRACTION_CREATED", actor_id="system", actor_type="SYSTEM",
                              metadata={"document_id": document_id})
    return extracted


@router.get("/api/documents/{document_id}/extraction", response_model=Dict[str, Any])
def get_document_extraction(document_id: str):
    """Retrieves the draft clinical extraction facts for editing."""
    extraction = docrepo.get_extraction(document_id)
    if not extraction:
        raise HTTPException(status_code=404, detail="Document extraction draft not found.")
    return extraction


@router.patch("/api/documents/{document_id}/extraction", response_model=Dict[str, Any])
def edit_document_extraction(
    document_id: str,
    update_data: Dict[str, Any] = Body(...),
    reviewer_id: str = Query("demo_reviewer", description="ID of reviewing nurse or specialist")
):
    """Allows a reviewer to edit, add, or remove clinical facts, saving edit histories."""
    current = docrepo.get_extraction(document_id)
    if not current:
        raise HTTPException(status_code=404, detail="Document extraction record not found.")
    if current.get("status") == "CONFIRMED":
        raise HTTPException(status_code=409, detail="Extraction is confirmed and locked.")

    protected = {"_id", "document_id", "version", "edit_history", "status"}
    edit_logs = list(current.get("edit_history", []))
    new_version = int(current.get("version", 1)) + 1
    for field_k, new_val in update_data.items():
        if field_k in protected:
            continue
        orig_val = current.get(field_k)
        if orig_val != new_val:
            edit_logs.append({"original_value": orig_val, "new_value": new_val, "reviewer_id": reviewer_id, "timestamp": _now(),
                              "edit_reason": "Manual reviewer corrections during confirmation"})
    fields = {k: v for k, v in update_data.items() if k not in protected}
    fields.update({"version": new_version, "edit_history": edit_logs})
    updated = docrepo.save_extraction(document_id, fields)
    AuditLogService.log_event(authorization_id="SYSTEM", event_type="DOCUMENT_EXTRACTION_EDITED", actor_id=reviewer_id, actor_type="REVIEWER",
                              metadata={"document_id": document_id, "new_version": new_version})
    return updated


@router.post("/api/documents/{document_id}/confirm", response_model=Dict[str, Any])
def confirm_document_extraction(document_id: str, reviewer_id: str = Query("demo_reviewer")):
    """Confirms the extracted patient clinical evidence facts, locking modifications."""
    if not docrepo.get_extraction(document_id):
        raise HTTPException(status_code=404, detail="Document extraction draft not found.")
    docrepo.save_extraction(document_id, {"status": "CONFIRMED"})
    docrepo.update_document(document_id, upload_status="CONFIRMED")
    AuditLogService.log_event(authorization_id="SYSTEM", event_type="DOCUMENT_EXTRACTION_CONFIRMED", actor_id=reviewer_id, actor_type="REVIEWER",
                              metadata={"document_id": document_id})
    return {"status": "success", "document_id": document_id, "extraction_status": "CONFIRMED"}


def _patient_from_extraction(patient: Dict[str, Any]) -> Dict[str, Any]:
    name = (patient.get("name") or "").strip()
    parts = name.split()
    return {"first_name": parts[0] if parts else "Unknown", "last_name": parts[-1] if len(parts) > 1 else "",
            "dob": patient.get("dob"), "gender": patient.get("gender") or "unknown"}


@router.post("/api/prior-auth/from-document", response_model=Dict[str, Any])
def create_prior_auth_from_document(
    document_id: str = Query(...),
    hcpcs_override: Optional[str] = Query(None),
    state_override: Optional[str] = Query(None),
    dos_override: Optional[str] = Query(None),
    reviewer_id: str = Query("demo_reviewer")
):
    """Generates a prior authorization request from confirmed document facts."""
    doc = docrepo.get_document(document_id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document record not found.")
    extraction = docrepo.get_extraction(document_id)
    if not extraction:
        raise HTTPException(status_code=404, detail="Document extraction draft not found.")
    if extraction.get("status") != "CONFIRMED":
        raise HTTPException(status_code=400, detail="Cannot run prior authorization. Reviewer must confirm extracted facts first.")

    req_service = extraction.get("requested_service", {})
    hcpcs = hcpcs_override or req_service.get("code")
    state = state_override or extraction.get("geography", {}).get("state")
    dos = dos_override or req_service.get("date_of_service") or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    if not hcpcs or not state:
        raise HTTPException(status_code=400, detail=f"Missing mandatory policy routing fields: hcpcs={hcpcs}, state={state}. Prompts manual input.")

    patient_id = doc.get("patient_id")
    if not patient_id:
        patient_id = f"PT_DOC_{str(uuid.uuid4())[:6].upper()}"
        repo.upsert_patient({"patient_id": patient_id, **_patient_from_extraction(extraction.get("patient", {})),
                             "insurance_plan": "Medicare Advantage", "member_id": f"MBR_{patient_id}", "source": "uploaded_document"})
        docrepo.update_document(document_id, patient_id=patient_id)

    request_id = f"AUTH-DOC-{str(uuid.uuid4())[:6].upper()}"
    # Diagnoses come only from the document. Nothing is invented when none were extracted.
    diag_codes = [d["code"] for d in extraction.get("diagnoses", []) if d.get("code")]
    npi = (extraction.get("provider", {}) or {}).get("npi")
    provider_id = npi if npi and repo.get_provider(npi) else None
    try:
        req = repo.create_request({
            "authorization_id": request_id, "patient_id": patient_id, "provider_id": provider_id, "requested_service": {"code": hcpcs},
            "diagnosis_codes": diag_codes, "request_date": dos, "clinical_indication": extraction.get("clinical_indication") or "",
            "provider_justification": extraction.get("provider_justification") or "", "state_code": state,
            "source": f"uploaded_document_{document_id}"})
    except (repo.NotFound, ValueError) as e:
        raise HTTPException(status_code=422, detail=str(e))
    docrepo.update_document(document_id, authorization_id=request_id)
    AuditLogService.log_event(authorization_id=request_id, event_type="DOCUMENT_ATTACHED_TO_AUTHORIZATION", actor_id=reviewer_id,
                              actor_type="REVIEWER", metadata={"document_id": document_id})
    return req


@router.post("/api/prior-auth/{authorization_id}/documents", response_model=Dict[str, Any])
def attach_document_to_authorization(authorization_id: str, document_id: str = Query(...), reviewer_id: str = Query("demo_reviewer")):
    """Attaches an uploaded document to an existing prior authorization case."""
    req = repo.get_request(authorization_id)
    if not req:
        raise HTTPException(status_code=404, detail="Authorization request not found.")
    if not docrepo.get_document(document_id):
        raise HTTPException(status_code=404, detail="Document record not found.")
    docrepo.update_document(document_id, authorization_id=authorization_id, patient_id=req["patient_id"])
    AuditLogService.log_event(authorization_id=authorization_id, event_type="DOCUMENT_ATTACHED_TO_AUTHORIZATION", actor_id=reviewer_id,
                              actor_type="REVIEWER", metadata={"document_id": document_id})
    return {"status": "success", "authorization_id": authorization_id, "document_id": document_id}


@router.post("/api/documents/{document_id}/evaluate", response_model=Dict[str, Any])
def evaluate_document_endpoint(
    document_id: str,
    hcpcs_override: Optional[str] = Query(None),
    state_override: Optional[str] = Query(None),
    dos_override: Optional[str] = Query(None),
    reviewer_id: str = Query("demo_reviewer")
):
    """Runs the full orchestration for a confirmed document, returning evaluations and decisions."""
    try:
        return DocumentPriorAuthEvaluationService.evaluate_document(
            document_id=document_id, hcpcs_override=hcpcs_override, state_override=state_override,
            dos_override=dos_override, reviewer_id=reviewer_id)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
