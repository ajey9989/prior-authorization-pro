"""Normalized PostgreSQL schema (SQLAlchemy 2.0).

Design rules
* UUID primary keys; business keys (``request_key`` etc.) are unique so existing API ids keep working.
* Timestamps are timezone-aware.
* NO file contents: no BYTEA, no large objects, no base64. ``patient_documents`` holds metadata
  only; uploaded files are parsed in memory and discarded.
* JSONB is used only for structured, schema-validated AI/pipeline output (evaluation bundle, decision
  result, evidence packet), never for file payloads.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Any, Optional

from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    Boolean, CheckConstraint, Date, DateTime, Float, ForeignKey, Index, Integer, String, Text,
    UniqueConstraint, func, text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

EMBEDDING_DIM = 1536
DISPOSITIONS = ("APPROVE", "DENY", "PEND", "NURSE_REVIEW", "DECISION_SUPPORT_UNAVAILABLE")
REVIEW_ACTIONS = ("ACCEPT_RECOMMENDATION", "REQUEST_MORE_INFORMATION", "ESCALATE", "OVERRIDE_RECOMMENDATION", "NO_ACTION")
ROLES = ("ADMIN", "REVIEWER", "VIEWER")


class Base(DeclarativeBase):
    pass


def _uuid() -> Mapped[uuid.UUID]:
    return mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)


def _in(col: str, values: tuple) -> str:
    return f"{col} IN ({', '.join(repr(v) for v in values)})"


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


# ---------------------------------------------------------------- identity
class Role(Base):
    __tablename__ = "roles"
    name: Mapped[str] = mapped_column(String(32), primary_key=True)
    description: Mapped[str] = mapped_column(String(200), default="")
    __table_args__ = (CheckConstraint(_in("name", ROLES), name="ck_roles_name"),)


class User(Base, TimestampMixin):
    __tablename__ = "users"
    id: Mapped[uuid.UUID] = _uuid()
    username: Mapped[str] = mapped_column(String(80), unique=True, nullable=False)
    display_name: Mapped[str] = mapped_column(String(120), default="")
    role: Mapped[str] = mapped_column(ForeignKey("roles.name"), nullable=False, default="REVIEWER")
    password_hash: Mapped[Optional[str]] = mapped_column(String(300))  # PBKDF2 string, never plaintext
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)


# ---------------------------------------------------------------- people
class Patient(Base, TimestampMixin):
    __tablename__ = "patients"
    id: Mapped[uuid.UUID] = _uuid()
    patient_key: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    first_name: Mapped[Optional[str]] = mapped_column(String(100))
    last_name: Mapped[Optional[str]] = mapped_column(String(100))
    birth_date: Mapped[Optional[date]] = mapped_column(Date)
    gender: Mapped[Optional[str]] = mapped_column(String(32))
    state_code: Mapped[Optional[str]] = mapped_column(String(2))
    source: Mapped[str] = mapped_column(String(40), default="manual", nullable=False)
    extra: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)  # additional structured demographics only
    insurance: Mapped[list["InsuranceRecord"]] = relationship(back_populates="patient", cascade="all, delete-orphan")
    __table_args__ = (
        CheckConstraint("state_code IS NULL OR char_length(state_code)=2", name="ck_patients_state"),
        Index("ix_patients_name", "last_name", "first_name"),
    )


class InsuranceRecord(Base, TimestampMixin):
    __tablename__ = "insurance_records"
    id: Mapped[uuid.UUID] = _uuid()
    patient_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("patients.id", ondelete="CASCADE"), nullable=False, index=True)
    plan_name: Mapped[str] = mapped_column(String(160), nullable=False)
    coverage_type: Mapped[Optional[str]] = mapped_column(String(60))  # e.g. Medicare Part B
    member_ref: Mapped[Optional[str]] = mapped_column(String(80))
    effective_date: Mapped[Optional[date]] = mapped_column(Date)
    end_date: Mapped[Optional[date]] = mapped_column(Date)
    patient: Mapped[Patient] = relationship(back_populates="insurance")


class Provider(Base, TimestampMixin):
    __tablename__ = "providers"
    id: Mapped[uuid.UUID] = _uuid()
    provider_key: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    first_name: Mapped[Optional[str]] = mapped_column(String(100))
    last_name: Mapped[Optional[str]] = mapped_column(String(100))
    npi: Mapped[Optional[str]] = mapped_column(String(10), unique=True)
    specialty: Mapped[Optional[str]] = mapped_column(String(120))
    facility_name: Mapped[Optional[str]] = mapped_column(String(200))
    network_status: Mapped[Optional[str]] = mapped_column(String(40))
    __table_args__ = (CheckConstraint("npi IS NULL OR npi ~ '^[0-9]{10}$'", name="ck_providers_npi"),)


# ---------------------------------------------------------------- authorization
class AuthorizationRequest(Base, TimestampMixin):
    __tablename__ = "authorization_requests"
    id: Mapped[uuid.UUID] = _uuid()
    request_key: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    patient_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("patients.id"), nullable=False, index=True)
    provider_id: Mapped[Optional[uuid.UUID]] = mapped_column(ForeignKey("providers.id"), index=True)
    requested_code: Mapped[str] = mapped_column(String(20), nullable=False)
    requested_code_system: Mapped[str] = mapped_column(String(20), default="HCPCS", nullable=False)
    requested_description: Mapped[Optional[str]] = mapped_column(String(300))
    request_date: Mapped[Optional[date]] = mapped_column(Date)
    quantity: Mapped[Optional[float]] = mapped_column(Float)
    duration_days: Mapped[Optional[int]] = mapped_column(Integer)
    clinical_indication: Mapped[str] = mapped_column(Text, default="", nullable=False)
    provider_justification: Mapped[str] = mapped_column(Text, default="", nullable=False)
    state_code: Mapped[Optional[str]] = mapped_column(String(2))
    status: Mapped[str] = mapped_column(String(30), default="Pending", nullable=False)
    source: Mapped[str] = mapped_column(String(40), default="manual", nullable=False)
    created_by: Mapped[Optional[str]] = mapped_column(String(80))
    patient: Mapped[Patient] = relationship()
    provider: Mapped[Optional[Provider]] = relationship()
    diagnoses: Mapped[list["Diagnosis"]] = relationship(back_populates="request", cascade="all, delete-orphan")
    __table_args__ = (
        CheckConstraint("quantity IS NULL OR quantity >= 0", name="ck_authreq_qty"),
        CheckConstraint("duration_days IS NULL OR duration_days >= 0", name="ck_authreq_dur"),
        CheckConstraint("state_code IS NULL OR char_length(state_code)=2", name="ck_authreq_state"),
        Index("ix_authreq_status_created", "status", "created_at"),
        Index("ix_authreq_code", "requested_code"),
    )


class Diagnosis(Base, TimestampMixin):
    """ICD-10 diagnosis, either requested on an authorization or part of the patient's history."""
    __tablename__ = "diagnoses"
    id: Mapped[uuid.UUID] = _uuid()
    patient_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("patients.id", ondelete="CASCADE"), nullable=False, index=True)
    authorization_request_id: Mapped[Optional[uuid.UUID]] = mapped_column(ForeignKey("authorization_requests.id", ondelete="CASCADE"), index=True)
    code: Mapped[str] = mapped_column(String(12), nullable=False)
    code_canonical: Mapped[str] = mapped_column(String(12), nullable=False)  # no dot, upper-case
    code_system: Mapped[str] = mapped_column(String(20), default="ICD-10-CM", nullable=False)
    description: Mapped[Optional[str]] = mapped_column(String(300))
    onset_date: Mapped[Optional[date]] = mapped_column(Date)
    status: Mapped[Optional[str]] = mapped_column(String(30))
    request: Mapped[Optional[AuthorizationRequest]] = relationship(back_populates="diagnoses")
    __table_args__ = (Index("ix_diagnoses_canonical", "code_canonical"),)


class Procedure(Base, TimestampMixin):
    __tablename__ = "procedures"
    id: Mapped[uuid.UUID] = _uuid()
    patient_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("patients.id", ondelete="CASCADE"), nullable=False, index=True)
    authorization_request_id: Mapped[Optional[uuid.UUID]] = mapped_column(ForeignKey("authorization_requests.id", ondelete="SET NULL"), index=True)
    code: Mapped[Optional[str]] = mapped_column(String(20))
    description: Mapped[str] = mapped_column(String(300), nullable=False)
    performed_date: Mapped[Optional[date]] = mapped_column(Date)
    outcome: Mapped[Optional[str]] = mapped_column(String(200))


# ---------------------------------------------------------------- evidence (metadata + structured facts only)
class PatientDocument(Base, TimestampMixin):
    """Metadata about an uploaded document. The file itself is NEVER stored."""
    __tablename__ = "patient_documents"
    id: Mapped[uuid.UUID] = _uuid()
    document_key: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    authorization_request_id: Mapped[Optional[uuid.UUID]] = mapped_column(ForeignKey("authorization_requests.id", ondelete="SET NULL"), index=True)
    patient_id: Mapped[Optional[uuid.UUID]] = mapped_column(ForeignKey("patients.id", ondelete="SET NULL"), index=True)
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    file_type: Mapped[str] = mapped_column(String(10), nullable=False)
    mime_type: Mapped[str] = mapped_column(String(120), nullable=False)
    page_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    content_sha256: Mapped[Optional[str]] = mapped_column(String(64))  # fingerprint for de-duplication; not the content
    upload_status: Mapped[str] = mapped_column(String(30), default="UPLOADED", nullable=False)
    source_type: Mapped[str] = mapped_column(String(40), default="UPLOADED_DOCUMENT", nullable=False)
    extraction_status: Mapped[str] = mapped_column(String(20), default="PENDING", nullable=False)
    warnings: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    # Text parsed in memory at upload time (extracted clinical text only; the file itself is discarded).
    parsed_pages: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    parser: Mapped[Optional[str]] = mapped_column(String(30))
    __table_args__ = (CheckConstraint("file_type IN ('pdf','docx','txt')", name="ck_docs_type"),)


class DocumentExtraction(Base, TimestampMixin):
    """Structured clinical facts (and extracted text where permitted) derived from a document."""
    __tablename__ = "document_extractions"
    id: Mapped[uuid.UUID] = _uuid()
    document_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("patient_documents.id", ondelete="CASCADE"), nullable=False, index=True)
    version: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    status: Mapped[str] = mapped_column(String(30), default="DRAFT_EXTRACTION", nullable=False)
    extracted: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    __table_args__ = (UniqueConstraint("document_id", "version", name="uq_extraction_doc_version"),)


class ClinicalEvidence(Base, TimestampMixin):
    """One structured fact with provenance, tied to an authorization request."""
    __tablename__ = "clinical_evidence"
    id: Mapped[uuid.UUID] = _uuid()
    authorization_request_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("authorization_requests.id", ondelete="CASCADE"), nullable=False, index=True)
    document_id: Mapped[Optional[uuid.UUID]] = mapped_column(ForeignKey("patient_documents.id", ondelete="SET NULL"))
    fact_type: Mapped[str] = mapped_column(String(60), nullable=False)
    value: Mapped[str] = mapped_column(Text, nullable=False)
    display_value: Mapped[Optional[str]] = mapped_column(Text)
    source_kind: Mapped[str] = mapped_column(String(40), default="STRUCTURED", nullable=False)
    source_ref: Mapped[Optional[str]] = mapped_column(String(200))
    page_number: Mapped[Optional[int]] = mapped_column(Integer)
    source_text: Mapped[Optional[str]] = mapped_column(Text)
    extraction_method: Mapped[Optional[str]] = mapped_column(String(30))
    confidence: Mapped[Optional[float]] = mapped_column(Float)
    confirmation_status: Mapped[str] = mapped_column(String(20), default="CONFIRMED", nullable=False)
    __table_args__ = (Index("ix_evidence_type", "authorization_request_id", "fact_type"),)


class EvidencePacket(Base):
    """Compiled ClinicalEvidencePacket for an authorization (structured JSON)."""
    __tablename__ = "evidence_packets"
    id: Mapped[uuid.UUID] = _uuid()
    authorization_request_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("authorization_requests.id", ondelete="CASCADE"), nullable=False, index=True)
    packet: Mapped[dict] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


# ---------------------------------------------------------------- policy
class PolicyRecord(Base, TimestampMixin):
    """CMS NCD / LCD / Article metadata (policy text lives in policy_chunks)."""
    __tablename__ = "policy_records"
    id: Mapped[uuid.UUID] = _uuid()
    doc_type: Mapped[str] = mapped_column(String(10), nullable=False)
    canonical_id: Mapped[str] = mapped_column(String(32), nullable=False)
    display_id: Mapped[Optional[str]] = mapped_column(String(32))
    version: Mapped[str] = mapped_column(String(16), nullable=False, default="")
    title: Mapped[str] = mapped_column(Text, nullable=False, default="")
    status: Mapped[Optional[str]] = mapped_column(String(10))
    jurisdiction: Mapped[Optional[str]] = mapped_column(Text)
    effective_date: Mapped[Optional[str]] = mapped_column(String(20))
    end_date: Mapped[Optional[str]] = mapped_column(String(20))
    url: Mapped[Optional[str]] = mapped_column(Text)
    source_file: Mapped[Optional[str]] = mapped_column(String(200))
    attributes: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    hcpcs_codes: Mapped[list["PolicyHcpcs"]] = relationship(cascade="all, delete-orphan")
    __table_args__ = (
        UniqueConstraint("doc_type", "canonical_id", "version", name="uq_policy_doc_version"),
        CheckConstraint("doc_type IN ('NCD','LCD','ARTICLE')", name="ck_policy_type"),
        Index("ix_policy_display", "display_id"),
    )


class PolicyHcpcs(Base):
    __tablename__ = "policy_hcpcs"
    policy_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("policy_records.id", ondelete="CASCADE"), primary_key=True)
    hcpcs_code: Mapped[str] = mapped_column(String(10), primary_key=True)
    __table_args__ = (Index("ix_policy_hcpcs_code", "hcpcs_code"),)


class PolicyRequirement(Base, TimestampMixin):
    __tablename__ = "policy_requirements"
    id: Mapped[uuid.UUID] = _uuid()
    requirement_key: Mapped[str] = mapped_column(String(120), unique=True, nullable=False)
    policy_id: Mapped[Optional[uuid.UUID]] = mapped_column(ForeignKey("policy_records.id", ondelete="CASCADE"), index=True)
    section: Mapped[Optional[str]] = mapped_column(String(80))
    citation: Mapped[str] = mapped_column(String(200), nullable=False)
    requirement_text: Mapped[str] = mapped_column(Text, nullable=False)
    requirement_type: Mapped[str] = mapped_column(String(40), default="OTHER_CLINICAL", nullable=False)
    mandatory: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    conditional: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    structured_constraints: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    extraction_method: Mapped[Optional[str]] = mapped_column(String(30))
    extraction_confidence: Mapped[Optional[float]] = mapped_column(Float)


class PolicyChunk(Base):
    """Policy text chunk + embedding for pgvector similarity search. Text only; never binaries."""
    __tablename__ = "policy_chunks"
    id: Mapped[uuid.UUID] = _uuid()
    policy_id: Mapped[Optional[uuid.UUID]] = mapped_column(ForeignKey("policy_records.id", ondelete="CASCADE"), index=True)
    document_type: Mapped[str] = mapped_column(String(10), nullable=False)
    document_id: Mapped[str] = mapped_column(String(32), nullable=False)
    document_version: Mapped[Optional[str]] = mapped_column(String(16))
    section: Mapped[Optional[str]] = mapped_column(String(80))
    chunk_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    source_field: Mapped[Optional[str]] = mapped_column(String(80))
    title: Mapped[Optional[str]] = mapped_column(Text)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    embedding = mapped_column(Vector(EMBEDDING_DIM), nullable=True)  # NULL until embedded
    embedding_model: Mapped[Optional[str]] = mapped_column(String(80))
    __table_args__ = (
        UniqueConstraint("document_type", "document_id", "document_version", "section", "chunk_order", name="uq_chunk_position"),
        Index("ix_chunks_doc", "document_id", "section"),
    )


# ---------------------------------------------------------------- pipeline output
class Evaluation(Base):
    __tablename__ = "evaluations"
    id: Mapped[uuid.UUID] = _uuid()
    evaluation_key: Mapped[str] = mapped_column(String(80), unique=True, nullable=False)
    authorization_request_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("authorization_requests.id", ondelete="CASCADE"), nullable=False, index=True)
    bundle: Mapped[dict] = mapped_column(JSONB, nullable=False)  # EvaluationBundle (structured)
    requirements_total: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    met: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    not_met: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    unclear: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    matches: Mapped[list["EvidenceMatch"]] = relationship(cascade="all, delete-orphan")


class EvidenceMatch(Base):
    """One requirement-vs-evidence outcome inside an evaluation."""
    __tablename__ = "evidence_matches"
    id: Mapped[uuid.UUID] = _uuid()
    evaluation_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("evaluations.id", ondelete="CASCADE"), nullable=False, index=True)
    requirement_key: Mapped[str] = mapped_column(String(120), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    rationale: Mapped[Optional[str]] = mapped_column(Text)
    policy_citation: Mapped[Optional[str]] = mapped_column(String(200))
    detail: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    __table_args__ = (CheckConstraint("status IN ('MET','NOT_MET','UNCLEAR','NOT_APPLICABLE')", name="ck_match_status"),)


class AiAnalysis(Base):
    """Every pipeline stage run, successful or not, so unavailable AI is recorded honestly."""
    __tablename__ = "ai_analyses"
    id: Mapped[uuid.UUID] = _uuid()
    authorization_request_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("authorization_requests.id", ondelete="CASCADE"), nullable=False, index=True)
    stage: Mapped[str] = mapped_column(String(30), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    provider: Mapped[Optional[str]] = mapped_column(String(40))
    model: Mapped[Optional[str]] = mapped_column(String(120))
    output: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    error: Mapped[Optional[str]] = mapped_column(Text)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    finished_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    __table_args__ = (
        CheckConstraint("stage IN ('ROUTE','EVALUATE','DECISION','EXPLAIN','EXTRACT')", name="ck_ai_stage"),
        CheckConstraint("status IN ('SUCCEEDED','FAILED','UNAVAILABLE')", name="ck_ai_status"),
        Index("ix_ai_req_stage", "authorization_request_id", "stage", "started_at"),
    )


class AuthorizationDecision(Base):
    """Decision-SUPPORT recommendation. Never a final determination: a human decides."""
    __tablename__ = "authorization_decisions"
    id: Mapped[uuid.UUID] = _uuid()
    decision_key: Mapped[str] = mapped_column(String(80), unique=True, nullable=False)
    authorization_request_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("authorization_requests.id", ondelete="CASCADE"), nullable=False, index=True)
    evaluation_id: Mapped[Optional[uuid.UUID]] = mapped_column(ForeignKey("evaluations.id", ondelete="SET NULL"))
    recommended_disposition: Mapped[str] = mapped_column(String(32), nullable=False)
    requires_human_review: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    certainty: Mapped[str] = mapped_column(String(10), nullable=False)
    rule_version: Mapped[str] = mapped_column(String(20), default="v1", nullable=False)
    result: Mapped[dict] = mapped_column(JSONB, nullable=False)  # DecisionSupportResult
    explanation: Mapped[Optional[dict]] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    __table_args__ = (
        CheckConstraint(_in("recommended_disposition", DISPOSITIONS), name="ck_decision_disposition"),
        CheckConstraint("certainty IN ('HIGH','MODERATE','LOW')", name="ck_decision_certainty"),
        CheckConstraint("requires_human_review", name="ck_decision_human_review"),  # oversight is mandatory
        Index("ix_decision_req_created", "authorization_request_id", "created_at"),
    )


# ---------------------------------------------------------------- review workflow
class ReviewerAction(Base):
    __tablename__ = "reviewer_actions"
    id: Mapped[uuid.UUID] = _uuid()
    review_key: Mapped[str] = mapped_column(String(80), unique=True, nullable=False)
    authorization_request_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("authorization_requests.id", ondelete="CASCADE"), nullable=False, index=True)
    decision_id: Mapped[Optional[uuid.UUID]] = mapped_column(ForeignKey("authorization_decisions.id", ondelete="SET NULL"))
    reviewer_id: Mapped[str] = mapped_column(String(80), nullable=False)
    action: Mapped[str] = mapped_column(String(30), nullable=False)
    intended_disposition: Mapped[Optional[str]] = mapped_column(String(32))
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    __table_args__ = (
        CheckConstraint(_in("action", REVIEW_ACTIONS), name="ck_review_action"),
        CheckConstraint("intended_disposition IS NULL OR " + _in("intended_disposition", DISPOSITIONS), name="ck_review_disp"),
        CheckConstraint("char_length(btrim(reason)) > 0", name="ck_review_reason"),
    )


class ReviewerAssignment(Base):
    __tablename__ = "reviewer_assignments"
    id: Mapped[uuid.UUID] = _uuid()
    authorization_request_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("authorization_requests.id", ondelete="CASCADE"), nullable=False, index=True)
    assignee_id: Mapped[str] = mapped_column(String(80), nullable=False)
    assigned_by: Mapped[str] = mapped_column(String(80), nullable=False)
    note: Mapped[Optional[str]] = mapped_column(Text)
    active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    assigned_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    released_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    __table_args__ = (
        # at most one active assignee per case
        Index("uq_assignment_active", "authorization_request_id", unique=True, postgresql_where=text("active")),
        Index("ix_assignment_assignee", "assignee_id", "active"),
    )


class ReviewComment(Base):
    __tablename__ = "review_comments"
    id: Mapped[uuid.UUID] = _uuid()
    authorization_request_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("authorization_requests.id", ondelete="CASCADE"), nullable=False, index=True)
    author_id: Mapped[str] = mapped_column(String(80), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    __table_args__ = (CheckConstraint("char_length(btrim(body)) > 0", name="ck_comment_body"),)


# ---------------------------------------------------------------- audit & notifications
class AuditLog(Base):
    """Append-only. Metadata must not contain clinical detail or credentials."""
    __tablename__ = "audit_logs"
    id: Mapped[uuid.UUID] = _uuid()
    event_key: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    authorization_request_id: Mapped[Optional[uuid.UUID]] = mapped_column(ForeignKey("authorization_requests.id", ondelete="SET NULL"), index=True)
    authorization_key: Mapped[Optional[str]] = mapped_column(String(64), index=True)  # survives request deletion
    event_type: Mapped[str] = mapped_column(String(60), nullable=False)
    actor_type: Mapped[str] = mapped_column(String(20), default="SYSTEM", nullable=False)
    actor_id: Mapped[str] = mapped_column(String(80), nullable=False)
    related_object_id: Mapped[Optional[str]] = mapped_column(String(100))
    event_metadata: Mapped[dict] = mapped_column("metadata", JSONB, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    __table_args__ = (Index("ix_audit_type_created", "event_type", "created_at"),)


class Notification(Base):
    __tablename__ = "notifications"
    id: Mapped[uuid.UUID] = _uuid()
    audit_log_id: Mapped[Optional[uuid.UUID]] = mapped_column(ForeignKey("audit_logs.id", ondelete="CASCADE"), unique=True)
    category: Mapped[str] = mapped_column(String(40), nullable=False)
    authorization_key: Mapped[Optional[str]] = mapped_column(String(64), index=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    detail: Mapped[Optional[str]] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    __table_args__ = (Index("ix_notifications_created", "created_at"),)


class NotificationRead(Base):
    __tablename__ = "notification_reads"
    reviewer_id: Mapped[str] = mapped_column(String(80), primary_key=True)
    read_up_to: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


# ---------------------------------------------------------------- patient clinical facts
# (table name, label column = the field the evidence builder reads, fact type)
FACT_TABLES = {
    "patient_medications": ("medication_name", "medication"),
    "diagnostic_results": ("test_name", "lab_result"),
    "vital_signs": ("vital_type", "vital_sign"),
    "allergies": ("allergen_name", "allergy"),
    "care_plans": ("current_treatment_plan", "care_plan"),
    "surgeries": ("surgery_type", "surgery"),
    "functional_status": ("physical_functional_status", "functional_status"),
    "clinical_assessments": ("assessment_type", "clinical_assessment"),
    "family_history": ("condition", "family_history"),
    "referrals": ("specialty_required", "referral"),
    "encounters": ("encounter_type", "encounter"),
    "medical_equipment": ("equipment_type", "medical_equipment"),
    "social_history": ("smoking_status", "social_history"),
}


def _fact_model(table: str, fact_type: str) -> type:
    attrs = {
        "__tablename__": table,
        "__table_args__": (Index(f"ix_{table}_patient_date", "patient_id", "event_date"),),
        "id": mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4),
        "patient_id": mapped_column(ForeignKey("patients.id", ondelete="CASCADE"), nullable=False, index=True),
        "label": mapped_column(Text, nullable=False),            # main value (e.g. medication name, test name)
        "event_date": mapped_column(Date),                        # when the fact applies / was recorded
        "details": mapped_column(JSONB, default=dict, nullable=False),  # remaining structured fields of the record
        "source": mapped_column(String(40), default="manual", nullable=False),
        "created_at": mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False),
        "updated_at": mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False),
        "__annotations__": {},
    }
    return type("Fact_" + table, (Base,), attrs)


FACT_MODELS = {t: _fact_model(t, ft) for t, (_lbl, ft) in FACT_TABLES.items()}
