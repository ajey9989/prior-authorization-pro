"""Repository layer over Neon PostgreSQL.

All functions open their own transaction via ``session_scope`` (commit on success, rollback on error)
unless a ``Session`` is passed in, in which case the caller owns the transaction.

Return values keep the legacy dict shapes (``request_id``, ``patient_id`` ...) so API response contracts
and the frontend are unchanged.
"""
from __future__ import annotations

import re
import uuid
from datetime import date, datetime, timezone
from typing import Any, Dict, Iterable, List, Optional, Tuple

from sqlalchemy import and_, delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.db import models as m
from app.db.pg import session_scope


# ------------------------------------------------------------------ helpers
class NotFound(LookupError):
    pass


class Conflict(ValueError):
    pass


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: Optional[datetime]) -> Optional[str]:
    return dt.isoformat() if dt else None


def _date(v: Any) -> Optional[date]:
    if v in (None, ""):
        return None
    if isinstance(v, date):
        return v if not isinstance(v, datetime) else v.date()
    try:
        return date.fromisoformat(str(v)[:10])
    except ValueError:
        return None


def _dt(v: Any) -> datetime:
    if isinstance(v, datetime):
        return v if v.tzinfo else v.replace(tzinfo=timezone.utc)
    try:
        d = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except (ValueError, TypeError):
        return _now()


def jsonable(v: Any) -> Any:
    """Make structured pipeline output JSON-safe (ObjectId -> str, datetime -> ISO, sets -> lists).
    Raw bytes are rejected: file contents must never reach the database."""
    if isinstance(v, dict):
        return {str(k): jsonable(x) for k, x in v.items()}
    if isinstance(v, (list, tuple, set, frozenset)):
        return [jsonable(x) for x in v]
    if isinstance(v, (bytes, bytearray, memoryview)):
        raise TypeError("Binary content must not be stored in Neon.")
    if isinstance(v, (datetime, date)):
        return v.isoformat()
    if isinstance(v, (str, int, float, bool)) or v is None:
        return v
    return str(v)  # ObjectId, Decimal, UUID, ...


def canonical_icd(code: str) -> str:
    return re.sub(r"[^A-Za-z0-9]", "", code or "").upper()


def _scope(session: Optional[Session]):
    """Context manager yielding ``session`` (caller-owned) or a fresh transaction."""
    from contextlib import contextmanager

    @contextmanager
    def _cm():
        if session is not None:
            yield session
        else:
            with session_scope() as s:
                yield s
    return _cm()


# ------------------------------------------------------------------ patients
def patient_to_dict(p: m.Patient) -> Dict[str, Any]:
    ins = p.insurance[0] if p.insurance else None
    d = dict(p.extra or {})
    d.update({
        "patient_id": p.patient_key,
        "first_name": p.first_name, "last_name": p.last_name,
        "dob": p.birth_date.isoformat() if p.birth_date else None,
        "gender": p.gender, "state_code": p.state_code,
        "insurance_plan": ins.plan_name if ins else d.get("insurance_plan"),
        "coverage_type": ins.coverage_type if ins else None,
        "member_id": ins.member_ref if ins else d.get("member_id"),
        "source": p.source,
    })
    return d


def upsert_patient(data: Dict[str, Any], session: Optional[Session] = None) -> Dict[str, Any]:
    key = str(data["patient_id"]).strip()
    with _scope(session) as s:
        p = s.scalar(select(m.Patient).where(m.Patient.patient_key == key))
        if p is None:
            p = m.Patient(patient_key=key)
            s.add(p)
        p.first_name = data.get("first_name") or p.first_name
        p.last_name = data.get("last_name") or p.last_name
        p.birth_date = _date(data.get("dob")) or p.birth_date
        p.gender = data.get("gender") or p.gender
        sc = (data.get("state_code") or "").strip().upper()[:2]
        p.state_code = sc or p.state_code
        p.source = data.get("source") or p.source or "manual"
        core = {"patient_id", "first_name", "last_name", "dob", "gender", "state_code", "insurance_plan", "member_id", "source", "coverage_type"}
        p.extra = {**(p.extra or {}), **{k: v for k, v in data.items() if k not in core and isinstance(v, (str, int, float, bool, type(None)))}}
        s.flush()
        plan = data.get("insurance_plan")
        if plan:
            ins = p.insurance[0] if p.insurance else None
            if ins is None:
                ins = m.InsuranceRecord(patient_id=p.id, plan_name=plan)
                s.add(ins)
            ins.plan_name = plan
            ins.coverage_type = data.get("coverage_type") or ins.coverage_type or plan
            ins.member_ref = data.get("member_id") or ins.member_ref
        s.flush()
        s.refresh(p)
        return patient_to_dict(p)


def get_patient(key: str, session: Optional[Session] = None) -> Optional[Dict[str, Any]]:
    with _scope(session) as s:
        p = s.scalar(select(m.Patient).where(m.Patient.patient_key == key))
        return patient_to_dict(p) if p else None


def list_patients(q: str = "", state: str = "", limit: int = 50, offset: int = 0, session: Optional[Session] = None, gender: str = "", insurance_plan: str = "") -> Tuple[int, List[Dict[str, Any]]]:
    limit = max(1, min(int(limit), 500))
    offset = max(0, int(offset))
    with _scope(session) as s:
        stmt = select(m.Patient).options(selectinload(m.Patient.insurance))
        if q:
            like = f"%{q.strip()}%"
            member = select(m.InsuranceRecord.patient_id).where(m.InsuranceRecord.member_ref.ilike(like))
            stmt = stmt.where((m.Patient.patient_key.ilike(like)) | (m.Patient.first_name.ilike(like)) | (m.Patient.last_name.ilike(like)) | m.Patient.id.in_(member))
        if gender:
            stmt = stmt.where(m.Patient.gender == gender)
        if insurance_plan:
            stmt = stmt.where(m.Patient.id.in_(select(m.InsuranceRecord.patient_id).where(m.InsuranceRecord.plan_name == insurance_plan)))
        if state:
            stmt = stmt.where(m.Patient.state_code == state.upper())
        total = s.scalar(select(func.count()).select_from(stmt.subquery())) or 0
        rows = s.scalars(stmt.order_by(m.Patient.last_name, m.Patient.first_name, m.Patient.patient_key).limit(limit).offset(offset)).all()
        return total, [patient_to_dict(p) for p in rows]


def delete_patient(key: str, session: Optional[Session] = None) -> bool:
    with _scope(session) as s:
        p = s.scalar(select(m.Patient).where(m.Patient.patient_key == key))
        if not p:
            return False
        if s.scalar(select(func.count()).select_from(m.AuthorizationRequest).where(m.AuthorizationRequest.patient_id == p.id)):
            raise Conflict("Patient has authorization requests and cannot be deleted.")
        s.delete(p)
        return True


def patient_conditions(key: str, session: Optional[Session] = None) -> List[Dict[str, Any]]:
    with _scope(session) as s:
        p = s.scalar(select(m.Patient).where(m.Patient.patient_key == key))
        if not p:
            return []
        rows = s.scalars(select(m.Diagnosis).where(m.Diagnosis.patient_id == p.id, m.Diagnosis.authorization_request_id.is_(None)).order_by(m.Diagnosis.onset_date)).all()
        return [{"diagnosis_code": r.code, "diagnosis_name": r.description, "onset_date": r.onset_date.isoformat() if r.onset_date else None, "status": r.status} for r in rows]


def add_patient_condition(key: str, code: str, name: str = "", onset: Any = None, status: str = "", session: Optional[Session] = None) -> None:
    with _scope(session) as s:
        p = s.scalar(select(m.Patient).where(m.Patient.patient_key == key))
        if not p:
            raise NotFound(key)
        s.add(m.Diagnosis(patient_id=p.id, code=code, code_canonical=canonical_icd(code), description=name or None, onset_date=_date(onset), status=status or None))


# ------------------------------------------------------------------ providers
def provider_to_dict(p: m.Provider) -> Dict[str, Any]:
    return {"provider_id": p.provider_key, "first_name": p.first_name, "last_name": p.last_name, "specialty": p.specialty,
            "facility_name": p.facility_name, "network_status": p.network_status, "npi": p.npi}


def upsert_provider(data: Dict[str, Any], session: Optional[Session] = None) -> Dict[str, Any]:
    key = str(data["provider_id"]).strip()
    with _scope(session) as s:
        p = s.scalar(select(m.Provider).where(m.Provider.provider_key == key))
        if p is None:
            p = m.Provider(provider_key=key)
            s.add(p)
        for src, dst in (("first_name", "first_name"), ("last_name", "last_name"), ("specialty", "specialty"),
                         ("facility_name", "facility_name"), ("network_status", "network_status"), ("npi", "npi")):
            if data.get(src) is not None:
                setattr(p, dst, data[src] or None)
        s.flush()
        return provider_to_dict(p)


def list_providers(limit: int = 100, session: Optional[Session] = None) -> List[Dict[str, Any]]:
    with _scope(session) as s:
        return [provider_to_dict(p) for p in s.scalars(select(m.Provider).order_by(m.Provider.last_name).limit(max(1, min(limit, 500))))]


def get_provider(key: str, session: Optional[Session] = None) -> Optional[Dict[str, Any]]:
    with _scope(session) as s:
        p = s.scalar(select(m.Provider).where(m.Provider.provider_key == key))
        return provider_to_dict(p) if p else None


# ------------------------------------------------------------------ authorization requests
def request_to_dict(r: m.AuthorizationRequest) -> Dict[str, Any]:
    code = r.requested_code
    return {
        "request_id": r.request_key,
        "patient_id": r.patient.patient_key,
        "provider_id": r.provider.provider_key if r.provider else None,
        "requested_procedure_code": {"source_value": code, "canonical_value": code, "display_value": code},
        "requested_description": r.requested_description,
        "diagnosis_code": [{"source_value": d.code, "canonical_value": d.code_canonical, "display_value": d.code} for d in r.diagnoses],
        "request_date": r.request_date.isoformat() if r.request_date else None,
        "requested_quantity": r.quantity,
        "requested_duration_days": r.duration_days,
        "clinical_indication": r.clinical_indication,
        "provider_justification": r.provider_justification,
        "status": r.status,
        "state_code": r.state_code,
        "source": r.source,
        "inserted_at": _iso(r.created_at),
    }


def _req_row(s: Session, key: str) -> m.AuthorizationRequest:
    r = s.scalar(select(m.AuthorizationRequest).where(m.AuthorizationRequest.request_key == key))
    if r is None:
        raise NotFound(f"Request '{key}' not found.")
    return r


def create_request(data: Dict[str, Any], session: Optional[Session] = None) -> Dict[str, Any]:
    """``data`` uses the legacy create payload keys. Raises Conflict/NotFound/ValueError."""
    with _scope(session) as s:
        pat = s.scalar(select(m.Patient).where(m.Patient.patient_key == data["patient_id"]))
        if pat is None:
            raise NotFound(f"Patient '{data['patient_id']}' not found.")
        prov = None
        if data.get("provider_id"):
            prov = s.scalar(select(m.Provider).where(m.Provider.provider_key == data["provider_id"]))
            if prov is None:
                raise NotFound(f"Provider '{data['provider_id']}' not found.")
        svc = data.get("requested_service") or {}
        code = (svc.get("code") or "").strip().upper()
        if not code:
            raise ValueError("A requested service code is required.")
        sc = (data.get("state_code") or "").strip().upper() or None
        r = m.AuthorizationRequest(
            request_key=data["authorization_id"], patient_id=pat.id, provider_id=prov.id if prov else None,
            requested_code=code, requested_code_system=svc.get("code_system", "HCPCS"), requested_description=svc.get("display") or svc.get("description"),
            request_date=_date(data.get("request_date")), quantity=data.get("quantity"), duration_days=data.get("duration"),
            clinical_indication=data.get("clinical_indication") or "", provider_justification=data.get("provider_justification") or "",
            state_code=sc, source=data.get("source") or "manual", created_by=data.get("created_by"),
        )
        s.add(r)
        try:
            s.flush()
        except IntegrityError as e:
            s.rollback()
            if "request_key" in str(e.orig) or "authorization_requests" in str(e.orig):
                raise Conflict(f"Request ID '{data['authorization_id']}' already exists.") from e
            raise
        for c in data.get("diagnosis_codes") or []:
            s.add(m.Diagnosis(patient_id=pat.id, authorization_request_id=r.id, code=c, code_canonical=canonical_icd(c)))
        s.flush()
        s.refresh(r)
        return request_to_dict(r)


def get_request(key: str, session: Optional[Session] = None) -> Optional[Dict[str, Any]]:
    with _scope(session) as s:
        r = s.scalar(select(m.AuthorizationRequest).where(m.AuthorizationRequest.request_key == key))
        return request_to_dict(r) if r else None


def list_requests(limit: int = 100, offset: int = 0, status: str = "", session: Optional[Session] = None) -> Tuple[int, List[Dict[str, Any]]]:
    with _scope(session) as s:
        stmt = select(m.AuthorizationRequest).options(selectinload(m.AuthorizationRequest.patient), selectinload(m.AuthorizationRequest.provider), selectinload(m.AuthorizationRequest.diagnoses))
        if status:
            stmt = stmt.where(m.AuthorizationRequest.status == status)
        total = s.scalar(select(func.count()).select_from(select(m.AuthorizationRequest.id).where(*( [m.AuthorizationRequest.status == status] if status else [] )).subquery())) or 0
        rows = s.scalars(stmt.order_by(m.AuthorizationRequest.request_date.desc().nullslast(), m.AuthorizationRequest.created_at.desc())
                         .limit(max(1, min(limit, 1000))).offset(max(0, offset))).all()
        return total, [request_to_dict(r) for r in rows]


def update_request_status(key: str, status: str, session: Optional[Session] = None) -> None:
    with _scope(session) as s:
        _req_row(s, key).status = status


def delete_request(key: str, session: Optional[Session] = None) -> bool:
    with _scope(session) as s:
        r = s.scalar(select(m.AuthorizationRequest).where(m.AuthorizationRequest.request_key == key))
        if not r:
            return False
        s.delete(r)
        return True


# ------------------------------------------------------------------ audit + notifications
NOTIFY_TITLES = {
    "RECOMMENDATION_OVERRIDDEN": "Reviewer overrode a recommendation",
    "REVIEWER_ACTION_RECORDED": "Reviewer action recorded",
    "CASE_ASSIGNED": "Case assigned",
    "CASE_UNASSIGNED": "Case unassigned",
    "DECISION_SUPPORT_COMPUTED": "Decision-support recommendation computed",
    "EVALUATION_COMPLETED": "Policy evaluation completed",
    "POLICY_ROUTED": "Policy routing completed",
}


def log_audit(authorization_key: Optional[str], event_type: str, actor_id: str = "system", actor_type: str = "SYSTEM",
              related_object_id: Optional[str] = None, metadata: Optional[Dict[str, Any]] = None,
              session: Optional[Session] = None) -> Dict[str, Any]:
    with _scope(session) as s:
        req = s.scalar(select(m.AuthorizationRequest).where(m.AuthorizationRequest.request_key == authorization_key)) if authorization_key else None
        evt = m.AuditLog(event_key=f"EVT-{authorization_key or 'GLOBAL'}-{uuid.uuid4().hex[:8]}", authorization_request_id=req.id if req else None,
                         authorization_key=authorization_key, event_type=event_type, actor_type=actor_type, actor_id=actor_id,
                         related_object_id=related_object_id, event_metadata=jsonable(metadata or {}))
        s.add(evt)
        s.flush()
        s.add(m.Notification(audit_log_id=evt.id, category=event_type, authorization_key=authorization_key,
                             title=NOTIFY_TITLES.get(event_type, event_type.replace("_", " ").title()),
                             detail=f"Case {authorization_key} · by {actor_id}" if authorization_key else None))
        s.flush()
        s.refresh(evt)
        return audit_to_dict(evt)


def audit_to_dict(e: m.AuditLog) -> Dict[str, Any]:
    return {"event_id": e.event_key, "authorization_id": e.authorization_key, "event_type": e.event_type, "actor_type": e.actor_type,
            "actor_id": e.actor_id, "timestamp": _iso(e.created_at), "related_object_id": e.related_object_id, "metadata": e.event_metadata or {}}


def audit_events(authorization_key: str, session: Optional[Session] = None) -> List[Dict[str, Any]]:
    with _scope(session) as s:
        rows = s.scalars(select(m.AuditLog).where(m.AuditLog.authorization_key == authorization_key).order_by(m.AuditLog.created_at)).all()
        return [audit_to_dict(e) for e in rows]


_SEVERITY = {"RECOMMENDATION_OVERRIDDEN": "warning"}


def list_notifications(limit: int = 100, session: Optional[Session] = None) -> List[Dict[str, Any]]:
    """Same shape as the previous audit-derived feed (id, title, severity, actor, timestamp, metadata)."""
    with _scope(session) as s:
        rows = s.execute(select(m.Notification, m.AuditLog).join(m.AuditLog, m.AuditLog.id == m.Notification.audit_log_id)
                         .order_by(m.Notification.created_at.desc()).limit(max(1, min(limit, 500)))).all()
        out = []
        for n, e in rows:
            sev = _SEVERITY.get(e.event_type, "info")
            if "FAIL" in e.event_type or "ERROR" in e.event_type:
                sev = "error"
            out.append({"id": e.event_key, "authorization_id": e.authorization_key, "event_type": e.event_type, "title": n.title,
                        "severity": sev, "actor_id": e.actor_id, "actor_type": e.actor_type, "timestamp": _iso(e.created_at),
                        "metadata": e.event_metadata or {}})
        return out


def notification_read_state(reviewer_id: str, session: Optional[Session] = None) -> Optional[str]:
    with _scope(session) as s:
        r = s.get(m.NotificationRead, reviewer_id)
        return _iso(r.read_up_to) if r else None


def mark_notifications_read(reviewer_id: str, up_to: Optional[str], session: Optional[Session] = None) -> str:
    """Monotonic: never moves the read marker backwards."""
    with _scope(session) as s:
        target = _dt(up_to) if up_to else _now()
        r = s.get(m.NotificationRead, reviewer_id)
        if r is None:
            r = m.NotificationRead(reviewer_id=reviewer_id, read_up_to=target)
            s.add(r)
        elif target > r.read_up_to:
            r.read_up_to = target
        s.flush()
        return _iso(r.read_up_to)  # type: ignore[return-value]


# ------------------------------------------------------------------ pipeline outputs
def save_ai_analysis(authorization_key: str, stage: str, status: str, output: Optional[Dict[str, Any]] = None, error: Optional[str] = None,
                     provider: Optional[str] = None, model: Optional[str] = None, session: Optional[Session] = None) -> None:
    with _scope(session) as s:
        r = _req_row(s, authorization_key)
        s.add(m.AiAnalysis(authorization_request_id=r.id, stage=stage, status=status, output=jsonable(output or {}), error=(error or None) and str(error)[:2000],
                           provider=provider, model=model, finished_at=_now()))


def latest_ai_analysis(authorization_key: str, stage: str, session: Optional[Session] = None) -> Optional[Dict[str, Any]]:
    with _scope(session) as s:
        r = s.scalar(select(m.AuthorizationRequest).where(m.AuthorizationRequest.request_key == authorization_key))
        if not r:
            return None
        a = s.scalar(select(m.AiAnalysis).where(m.AiAnalysis.authorization_request_id == r.id, m.AiAnalysis.stage == stage).order_by(m.AiAnalysis.started_at.desc()).limit(1))
        if not a:
            return None
        return {"status": a.status, "output": a.output, "error": a.error, "provider": a.provider, "model": a.model, "started_at": _iso(a.started_at)}


def save_evidence_packet(authorization_key: str, packet: Dict[str, Any], session: Optional[Session] = None) -> None:
    with _scope(session) as s:
        r = _req_row(s, authorization_key)
        s.add(m.EvidencePacket(authorization_request_id=r.id, packet=jsonable(packet)))


def latest_evidence_packet(authorization_key: str, session: Optional[Session] = None) -> Optional[Dict[str, Any]]:
    with _scope(session) as s:
        r = s.scalar(select(m.AuthorizationRequest).where(m.AuthorizationRequest.request_key == authorization_key))
        if not r:
            return None
        p = s.scalar(select(m.EvidencePacket).where(m.EvidencePacket.authorization_request_id == r.id).order_by(m.EvidencePacket.created_at.desc()).limit(1))
        return p.packet if p else None


def save_evaluation(bundle: Dict[str, Any], session: Optional[Session] = None) -> None:
    bundle = jsonable(bundle)
    with _scope(session) as s:
        r = _req_row(s, bundle["authorization_id"])
        summ = bundle.get("summary") or {}
        ev = m.Evaluation(evaluation_key=bundle["evaluation_id"], authorization_request_id=r.id, bundle=bundle,
                          requirements_total=int(summ.get("requirements_total", 0)), met=int(summ.get("met", 0)),
                          not_met=int(summ.get("not_met", 0)), unclear=int(summ.get("unclear", 0)))
        for re_ in bundle.get("requirement_evaluations") or []:
            st = re_.get("status")
            if st not in ("MET", "NOT_MET", "UNCLEAR", "NOT_APPLICABLE"):
                continue
            ev.matches.append(m.EvidenceMatch(requirement_key=str(re_.get("requirement_id"))[:120], status=st, rationale=re_.get("rationale"),
                                              policy_citation=re_.get("policy_citation"),
                                              detail={"matching": len(re_.get("matching_evidence") or []), "contradicting": len(re_.get("contradicting_evidence") or []),
                                                      "missing": re_.get("missing_information") or []}))
        s.add(ev)


def latest_evaluation(authorization_key: str, session: Optional[Session] = None) -> Optional[Dict[str, Any]]:
    with _scope(session) as s:
        r = s.scalar(select(m.AuthorizationRequest).where(m.AuthorizationRequest.request_key == authorization_key))
        if not r:
            return None
        e = s.scalar(select(m.Evaluation).where(m.Evaluation.authorization_request_id == r.id).order_by(m.Evaluation.created_at.desc()).limit(1))
        return e.bundle if e else None


def evaluation_by_key(evaluation_key: str, session: Optional[Session] = None) -> Optional[Dict[str, Any]]:
    with _scope(session) as s:
        e = s.scalar(select(m.Evaluation).where(m.Evaluation.evaluation_key == evaluation_key))
        return e.bundle if e else None


def save_decision(result: Dict[str, Any], session: Optional[Session] = None) -> None:
    result = jsonable(result)
    with _scope(session) as s:
        r = _req_row(s, result["authorization_id"])
        ev = s.scalar(select(m.Evaluation).where(m.Evaluation.evaluation_key == result.get("evaluation_id")))
        s.add(m.AuthorizationDecision(
            decision_key=result["decision_id"], authorization_request_id=r.id, evaluation_id=ev.id if ev else None,
            recommended_disposition=result["recommended_disposition"], requires_human_review=True,  # oversight is never optional
            certainty=result.get("decision_certainty", "LOW"), rule_version=result.get("rule_version", "v1"), result=result,
            created_at=_dt(result.get("created_at"))))


def _decision_dicts(rows: Iterable[m.AuthorizationDecision]) -> List[Dict[str, Any]]:
    return [d.result for d in rows]


def latest_decision(authorization_key: str, session: Optional[Session] = None) -> Optional[Dict[str, Any]]:
    with _scope(session) as s:
        r = s.scalar(select(m.AuthorizationRequest).where(m.AuthorizationRequest.request_key == authorization_key))
        if not r:
            return None
        d = s.scalar(select(m.AuthorizationDecision).where(m.AuthorizationDecision.authorization_request_id == r.id).order_by(m.AuthorizationDecision.created_at.desc()).limit(1))
        return d.result if d else None


def decision_by_key(decision_key: str, session: Optional[Session] = None) -> Optional[Dict[str, Any]]:
    with _scope(session) as s:
        d = s.scalar(select(m.AuthorizationDecision).where(m.AuthorizationDecision.decision_key == decision_key))
        return d.result if d else None


def decision_history(authorization_key: str, session: Optional[Session] = None) -> List[Dict[str, Any]]:
    with _scope(session) as s:
        r = s.scalar(select(m.AuthorizationRequest).where(m.AuthorizationRequest.request_key == authorization_key))
        if not r:
            return []
        return _decision_dicts(s.scalars(select(m.AuthorizationDecision).where(m.AuthorizationDecision.authorization_request_id == r.id).order_by(m.AuthorizationDecision.created_at.desc())))


def save_explanation(decision_key: str, explanation: Dict[str, Any], session: Optional[Session] = None) -> None:
    with _scope(session) as s:
        d = s.scalar(select(m.AuthorizationDecision).where(m.AuthorizationDecision.decision_key == decision_key))
        if d:
            d.explanation = jsonable(explanation)


def get_explanation(decision_key: str, session: Optional[Session] = None) -> Optional[Dict[str, Any]]:
    with _scope(session) as s:
        d = s.scalar(select(m.AuthorizationDecision).where(m.AuthorizationDecision.decision_key == decision_key))
        return d.explanation if d else None


# ------------------------------------------------------------------ review workflow
def action_to_dict(a: m.ReviewerAction, auth_key: str, decision_key: Optional[str], eval_key: Optional[str]) -> Dict[str, Any]:
    return {"review_id": a.review_key, "authorization_id": auth_key, "decision_id": decision_key, "evaluation_id": eval_key,
            "reviewer_id": a.reviewer_id, "action": a.action, "intended_disposition": a.intended_disposition,
            "reason": a.reason, "timestamp": _iso(a.created_at)}


def record_review_action(authorization_key: str, reviewer_id: str, action: str, reason: str, intended_disposition: Optional[str] = None,
                         session: Optional[Session] = None) -> Dict[str, Any]:
    """Atomically stores the reviewer action and its audit event (one transaction)."""
    with _scope(session) as s:
        r = _req_row(s, authorization_key)
        d = s.scalar(select(m.AuthorizationDecision).where(m.AuthorizationDecision.authorization_request_id == r.id).order_by(m.AuthorizationDecision.created_at.desc()).limit(1))
        if d is None:
            raise ValueError(f"No recommendation found to review for request '{authorization_key}'")
        if not (reason or "").strip():
            raise ValueError("A reason is required.")
        key = f"REV-{authorization_key}-{uuid.uuid4().hex[:8]}"
        a = m.ReviewerAction(review_key=key, authorization_request_id=r.id, decision_id=d.id, reviewer_id=reviewer_id, action=action,
                             intended_disposition=intended_disposition, reason=reason.strip())
        s.add(a)
        s.flush()
        log_audit(authorization_key, "RECOMMENDATION_OVERRIDDEN" if action == "OVERRIDE_RECOMMENDATION" else "REVIEWER_ACTION_RECORDED",
                  actor_id=reviewer_id, actor_type="REVIEWER", related_object_id=key,
                  metadata={"action": action, "original_recommendation": d.recommended_disposition,
                            "new_reviewer_disposition": intended_disposition or d.recommended_disposition}, session=s)
        s.refresh(a)
        return action_to_dict(a, authorization_key, d.decision_key, (d.result or {}).get("evaluation_id"))


def review_history(authorization_key: str, session: Optional[Session] = None) -> List[Dict[str, Any]]:
    with _scope(session) as s:
        r = s.scalar(select(m.AuthorizationRequest).where(m.AuthorizationRequest.request_key == authorization_key))
        if not r:
            return []
        out = []
        for a in s.scalars(select(m.ReviewerAction).where(m.ReviewerAction.authorization_request_id == r.id).order_by(m.ReviewerAction.created_at.desc())):
            dec = s.get(m.AuthorizationDecision, a.decision_id) if a.decision_id else None
            out.append(action_to_dict(a, authorization_key, dec.decision_key if dec else None, (dec.result or {}).get("evaluation_id") if dec else None))
        return out


def list_assignments(session: Optional[Session] = None) -> List[Dict[str, Any]]:
    with _scope(session) as s:
        rows = s.execute(select(m.ReviewerAssignment, m.AuthorizationRequest.request_key)
                         .join(m.AuthorizationRequest, m.AuthorizationRequest.id == m.ReviewerAssignment.authorization_request_id)
                         .where(m.ReviewerAssignment.active)).all()
        return [{"authorization_id": k, "assignee_id": a.assignee_id, "assigned_by": a.assigned_by, "note": a.note, "assigned_at": _iso(a.assigned_at)} for a, k in rows]


def assign_case(authorization_key: str, assignee_id: str, assigned_by: str, note: Optional[str] = None, session: Optional[Session] = None) -> Dict[str, Any]:
    with _scope(session) as s:
        r = _req_row(s, authorization_key)
        s.execute(update(m.ReviewerAssignment).where(m.ReviewerAssignment.authorization_request_id == r.id, m.ReviewerAssignment.active)
                  .values(active=False, released_at=_now()))
        a = m.ReviewerAssignment(authorization_request_id=r.id, assignee_id=assignee_id, assigned_by=assigned_by, note=(note or None))
        s.add(a)
        s.flush()
        log_audit(authorization_key, "CASE_ASSIGNED", actor_id=assigned_by, actor_type="REVIEWER", metadata={"assignee_id": assignee_id}, session=s)
        s.refresh(a)
        return {"authorization_id": authorization_key, "assignee_id": assignee_id, "assigned_by": assigned_by, "note": a.note, "assigned_at": _iso(a.assigned_at)}


def unassign_case(authorization_key: str, actor_id: str, session: Optional[Session] = None) -> bool:
    with _scope(session) as s:
        r = _req_row(s, authorization_key)
        res = s.execute(update(m.ReviewerAssignment).where(m.ReviewerAssignment.authorization_request_id == r.id, m.ReviewerAssignment.active)
                        .values(active=False, released_at=_now()))
        if res.rowcount:
            log_audit(authorization_key, "CASE_UNASSIGNED", actor_id=actor_id, actor_type="REVIEWER", session=s)
        return bool(res.rowcount)


def add_comment(authorization_key: str, author_id: str, body: str, session: Optional[Session] = None) -> Dict[str, Any]:
    with _scope(session) as s:
        r = _req_row(s, authorization_key)
        if not (body or "").strip():
            raise ValueError("Comment cannot be empty.")
        c = m.ReviewComment(authorization_request_id=r.id, author_id=author_id, body=body.strip())
        s.add(c)
        s.flush()
        s.refresh(c)
        return {"id": str(c.id), "authorization_id": authorization_key, "author_id": author_id, "body": c.body, "created_at": _iso(c.created_at)}


def list_comments(authorization_key: str, session: Optional[Session] = None) -> List[Dict[str, Any]]:
    with _scope(session) as s:
        r = s.scalar(select(m.AuthorizationRequest).where(m.AuthorizationRequest.request_key == authorization_key))
        if not r:
            return []
        return [{"id": str(c.id), "author_id": c.author_id, "body": c.body, "created_at": _iso(c.created_at)}
                for c in s.scalars(select(m.ReviewComment).where(m.ReviewComment.authorization_request_id == r.id).order_by(m.ReviewComment.created_at))]


# ------------------------------------------------------------------ queue + analytics
def list_cases(session: Optional[Session] = None, limit: int = 1000, offset: int = 0) -> List[Dict[str, Any]]:
    """Queue summary rows without N+1 queries (one query + one decision + one audit lookup per page)."""
    with _scope(session) as s:
        reqs = s.scalars(select(m.AuthorizationRequest).order_by(m.AuthorizationRequest.request_date.desc().nullslast(), m.AuthorizationRequest.created_at.desc())
                         .limit(limit).offset(offset)).all()
        ids = [r.id for r in reqs]
        latest_dec: Dict[Any, m.AuthorizationDecision] = {}
        if ids:
            for d in s.scalars(select(m.AuthorizationDecision).where(m.AuthorizationDecision.authorization_request_id.in_(ids)).order_by(m.AuthorizationDecision.created_at)):
                latest_dec[d.authorization_request_id] = d
        last_evt = dict(s.execute(select(m.AuditLog.authorization_key, func.max(m.AuditLog.created_at)).where(m.AuditLog.authorization_request_id.in_(ids)).group_by(m.AuditLog.authorization_key)).all()) if ids else {}
        out = []
        for r in reqs:
            d = latest_dec.get(r.id)
            res = d.result if d else {}
            name = f"{r.patient.first_name or ''} {r.patient.last_name or ''}".strip() or "Unknown"
            out.append({
                "authorization_id": r.request_key, "patient_name": name, "requested_service": r.requested_code, "urgency": "Standard",
                "current_recommendation": d.recommended_disposition if d else "AWAITING_INTAKE",
                "missing_information_count": len(res.get("missing_information", [])) if d else 0,
                "human_review_required": True,
                "last_updated": _iso(last_evt.get(r.request_key)) or (r.request_date.isoformat() if r.request_date else None),
            })
        return out


def analytics_counts(session: Optional[Session] = None) -> Dict[str, Any]:
    with _scope(session) as s:
        total = s.scalar(select(func.count()).select_from(m.AuthorizationRequest)) or 0
        latest = {}
        for d in s.scalars(select(m.AuthorizationDecision).order_by(m.AuthorizationDecision.created_at)):
            latest[d.authorization_request_id] = d.recommended_disposition
        dist: Dict[str, int] = {}
        for v in latest.values():
            dist[v] = dist.get(v, 0) + 1
        return {"total_requests": total, "distribution": dist, "awaiting": total - len(latest)}


# ------------------------------------------------------------------ patient clinical facts
NEON_FACT_TABLES = {"patient_conditions", "patient_procedures"} | set(m.FACT_TABLES)


def _fact_to_dict(table: str, patient_key: str, row: Any) -> Dict[str, Any]:
    label_field = m.FACT_TABLES[table][0]
    d = dict(row.details or {})
    d.update({"_id": str(row.id), "patient_id": patient_key, label_field: row.label})
    if row.event_date and "date" not in d:
        d["date"] = row.event_date.isoformat()
    return d


def add_patient_fact(patient_key: str, table: str, record: Dict[str, Any], source: str = "manual", session: Optional[Session] = None) -> Dict[str, Any]:
    """Stores one clinical fact. ``record`` uses the legacy field names (e.g. medication_name, test_name)."""
    if table not in m.FACT_TABLES:
        raise ValueError(f"Unknown fact type '{table}'.")
    label_field = m.FACT_TABLES[table][0]
    label = str(record.get(label_field) or "").strip()
    if not label:
        raise ValueError(f"'{label_field}' is required.")
    with _scope(session) as s:
        p = s.scalar(select(m.Patient).where(m.Patient.patient_key == patient_key))
        if not p:
            raise NotFound(f"Patient '{patient_key}' not found.")
        ev = None
        for k in ("date", "recorded_date", "start_date", "performed_date", "onset_date", "encounter_date", "supplied_date"):
            ev = ev or _date(record.get(k))
        row = m.FACT_MODELS[table](patient_id=p.id, label=label, event_date=ev, source=source,
                                   details=jsonable({k: v for k, v in record.items() if k != label_field and k not in ("patient_id", "_id")}))
        s.add(row)
        s.flush()
        return _fact_to_dict(table, patient_key, row)


def delete_patient_fact(patient_key: str, table: str, fact_id: str, session: Optional[Session] = None) -> bool:
    if table not in m.FACT_TABLES:
        raise ValueError(f"Unknown fact type '{table}'.")
    with _scope(session) as s:
        p = s.scalar(select(m.Patient).where(m.Patient.patient_key == patient_key))
        if not p:
            return False
        try:
            fid = uuid.UUID(fact_id)
        except ValueError:
            return False
        row = s.scalar(select(m.FACT_MODELS[table]).where(m.FACT_MODELS[table].id == fid, m.FACT_MODELS[table].patient_id == p.id))
        if not row:
            return False
        s.delete(row)
        return True


def patient_clinical_records(patient_key: str, collection: str, session: Optional[Session] = None) -> List[Dict[str, Any]]:
    """Facts for a patient in the legacy record shape used by the evidence builder."""
    with _scope(session) as s:
        p = s.scalar(select(m.Patient).where(m.Patient.patient_key == patient_key))
        if not p:
            return []
        if collection == "patient_conditions":
            rows = s.scalars(select(m.Diagnosis).where(m.Diagnosis.patient_id == p.id, m.Diagnosis.authorization_request_id.is_(None))).all()
            return [{"_id": str(r.id), "patient_id": patient_key, "diagnosis_code": r.code, "diagnosis_name": r.description,
                     "onset_date": r.onset_date.isoformat() if r.onset_date else None} for r in rows]
        if collection == "patient_procedures":
            rows = s.scalars(select(m.Procedure).where(m.Procedure.patient_id == p.id)).all()
            return [{"_id": str(r.id), "patient_id": patient_key, "procedure_code": r.code, "procedure_name": r.description,
                     "performed_date": r.performed_date.isoformat() if r.performed_date else None} for r in rows]
        if collection in m.FACT_MODELS:
            model = m.FACT_MODELS[collection]
            return [_fact_to_dict(collection, patient_key, r) for r in s.scalars(select(model).where(model.patient_id == p.id).order_by(model.event_date, model.created_at))]
        return []


def add_procedure(patient_key: str, description: str, code: Optional[str] = None, performed: Any = None, session: Optional[Session] = None) -> None:
    with _scope(session) as s:
        p = s.scalar(select(m.Patient).where(m.Patient.patient_key == patient_key))
        if not p:
            raise NotFound(patient_key)
        s.add(m.Procedure(patient_id=p.id, code=code, description=description, performed_date=_date(performed)))


# ------------------------------------------------------------------ analytics & patient overview
def analytics_inputs(session: Optional[Session] = None) -> Dict[str, Any]:
    """Raw material for /api/analytics/summary, in the legacy dict shapes."""
    with _scope(session) as s:
        reqs = s.scalars(select(m.AuthorizationRequest).options(selectinload(m.AuthorizationRequest.patient), selectinload(m.AuthorizationRequest.provider),
                                                                selectinload(m.AuthorizationRequest.diagnoses))).all()
        key_by_id = {r.id: r.request_key for r in reqs}
        decisions = [d.result for d in s.scalars(select(m.AuthorizationDecision).order_by(m.AuthorizationDecision.created_at))]
        evals = [{"authorization_id": key_by_id.get(e.authorization_request_id), "summary": {"requirements_total": e.requirements_total, "met": e.met},
                  "provenance": {"evaluated_at": _iso(e.created_at)}} for e in s.scalars(select(m.Evaluation).order_by(m.Evaluation.created_at))]
        actions = [{"authorization_id": key_by_id.get(a.authorization_request_id), "reviewer_id": a.reviewer_id, "action": a.action}
                   for a in s.scalars(select(m.ReviewerAction))]
        first_evt = {k: _iso(t) for k, t in s.execute(select(m.AuditLog.authorization_key, func.min(m.AuditLog.created_at)).where(m.AuditLog.authorization_key.is_not(None)).group_by(m.AuditLog.authorization_key)).all()}
        return {"requests": [request_to_dict(r) for r in reqs], "decisions": decisions, "evals": evals, "actions": actions, "first_event": first_evt}


def patient_overview(key: str, session: Optional[Session] = None) -> Optional[Dict[str, Any]]:
    with _scope(session) as s:
        p = s.scalar(select(m.Patient).options(selectinload(m.Patient.insurance)).where(m.Patient.patient_key == key))
        if not p:
            return None
        reqs = s.scalars(select(m.AuthorizationRequest).options(selectinload(m.AuthorizationRequest.patient), selectinload(m.AuthorizationRequest.provider),
                                                                selectinload(m.AuthorizationRequest.diagnoses))
                         .where(m.AuthorizationRequest.patient_id == p.id).order_by(m.AuthorizationRequest.request_date.desc().nullslast())).all()
        latest = {}
        for d in s.scalars(select(m.AuthorizationDecision).where(m.AuthorizationDecision.authorization_request_id.in_([r.id for r in reqs])).order_by(m.AuthorizationDecision.created_at)) if reqs else []:
            latest[d.authorization_request_id] = d.recommended_disposition
        out_reqs = []
        for r in reqs:
            d = request_to_dict(r)
            d["current_recommendation"] = latest.get(r.id, "AWAITING_INTAKE")
            out_reqs.append(d)
        docs = [{"document_id": d.document_key, "filename": d.filename, "file_type": d.file_type, "upload_status": d.upload_status,
                 "page_count": d.page_count, "created_at": _iso(d.created_at)}
                for d in s.scalars(select(m.PatientDocument).where(m.PatientDocument.patient_id == p.id))]
        procs = [{"procedure_code": r.code, "procedure_name": r.description, "performed_date": r.performed_date.isoformat() if r.performed_date else None}
                 for r in s.scalars(select(m.Procedure).where(m.Procedure.patient_id == p.id))]
        return {"patient": patient_to_dict(p), "authorization_requests": out_reqs, "documents": docs, "procedures": procs}


def patient_request_counts(keys: List[str], session: Optional[Session] = None) -> Dict[str, int]:
    with _scope(session) as s:
        rows = s.execute(select(m.Patient.patient_key, func.count(m.AuthorizationRequest.id)).join(m.AuthorizationRequest, m.AuthorizationRequest.patient_id == m.Patient.id)
                         .where(m.Patient.patient_key.in_(keys)).group_by(m.Patient.patient_key)).all()
        return {k: n for k, n in rows}


def patient_filter_options(session: Optional[Session] = None) -> Dict[str, List[str]]:
    with _scope(session) as s:
        genders = sorted(g for (g,) in s.execute(select(m.Patient.gender).distinct()) if g)
        plans = sorted(g for (g,) in s.execute(select(m.InsuranceRecord.plan_name).distinct()) if g)
        return {"genders": genders, "insurance_plans": plans}


def providers_search(q: Optional[str], limit: int, session: Optional[Session] = None) -> List[Dict[str, Any]]:
    with _scope(session) as s:
        stmt = select(m.Provider)
        if q:
            like = f"%{q.strip()}%"
            stmt = stmt.where(m.Provider.provider_key.ilike(like) | m.Provider.first_name.ilike(like) | m.Provider.last_name.ilike(like)
                              | m.Provider.facility_name.ilike(like) | m.Provider.specialty.ilike(like))
        return [provider_to_dict(p) for p in s.scalars(stmt.order_by(m.Provider.last_name).limit(limit))]
