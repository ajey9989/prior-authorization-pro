"""Catalog, analytics and notification endpoints used by the web console.

Patients, providers, analytics and notifications are served from Neon PostgreSQL.
The CMS policy corpus (/api/policies) is read from Neon `ref_documents`.
"""
import re
from collections import Counter, defaultdict
from datetime import datetime
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Query

from app.db.ref import get_ref_db
from app.db.repos import core as repo

router = APIRouter(prefix="/api", tags=["Catalog & Analytics"])

DISPOSITIONS = ["APPROVE", "DENY", "PEND", "NURSE_REVIEW", "DECISION_SUPPORT_UNAVAILABLE"]


def _clean(doc: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    if not doc:
        return {}
    out = dict(doc)
    out.pop("_id", None)
    return out


def _regex(q: str):
    return {"$regex": re.escape(q), "$options": "i"}


def _parse_ts(value: Any) -> Optional[datetime]:
    if not value or not isinstance(value, str):
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


# ----------------------------------------------------------------------------
# Patients
# ----------------------------------------------------------------------------
@router.get("/patients")
def list_patients(
    q: Optional[str] = Query(None, description="Search by patient name, patient ID or member ID"),
    gender: Optional[str] = None,
    insurance_plan: Optional[str] = None,
    limit: int = Query(25, ge=1, le=100),
    skip: int = Query(0, ge=0),
):
    total, rows = repo.list_patients(q=q or "", limit=limit, offset=skip, gender=gender or "", insurance_plan=insurance_plan or "")
    counts = repo.patient_request_counts([r["patient_id"] for r in rows])
    for r in rows:
        r["authorization_count"] = counts.get(r["patient_id"], 0)
    return {"total": total, "skip": skip, "limit": limit, "items": rows}


@router.get("/patients/filters")
def patient_filter_options():
    return repo.patient_filter_options()


@router.get("/patients/{patient_id}")
def get_patient(patient_id: str):
    from app.db.pg import session_scope
    with session_scope() as sess:  # one connection / transaction for all lookups
        ov = repo.patient_overview(patient_id, sess)
        conditions = repo.patient_conditions(patient_id, sess) if ov else []
        from app.db.models import FACT_TABLES
        facts = {t: repo.patient_clinical_records(patient_id, t, sess) for t in FACT_TABLES} if ov else {}
    if not ov:
        raise HTTPException(status_code=404, detail=f"Patient '{patient_id}' not found.")
    return {
        "patient": ov["patient"],
        "conditions": conditions,
        "medications": [_clean(x) for x in facts["patient_medications"]],
        "procedures": ov["procedures"],
        "diagnostic_results": [_clean(x) for x in facts["diagnostic_results"]],
        "encounters": [_clean(x) for x in facts["encounters"]],
        "facts": {k: [_clean(x) for x in v] for k, v in facts.items()},
        "authorization_requests": ov["authorization_requests"],
        "documents": ov["documents"],
    }


@router.post("/patients", status_code=201)
def create_patient(body: Dict[str, Any]):
    if not str(body.get("patient_id", "")).strip():
        raise HTTPException(status_code=422, detail="patient_id is required.")
    if repo.get_patient(str(body["patient_id"])):
        raise HTTPException(status_code=409, detail="Patient already exists.")
    return repo.upsert_patient(body)


@router.get("/patients/{patient_id}/facts/{fact_type}")
def list_patient_facts(patient_id: str, fact_type: str):
    from app.db.models import FACT_TABLES
    if fact_type not in FACT_TABLES:
        raise HTTPException(status_code=404, detail=f"Unknown fact type '{fact_type}'. Valid: {sorted(FACT_TABLES)}")
    if not repo.get_patient(patient_id):
        raise HTTPException(status_code=404, detail=f"Patient '{patient_id}' not found.")
    return repo.patient_clinical_records(patient_id, fact_type)


@router.post("/patients/{patient_id}/facts/{fact_type}", status_code=201)
def add_patient_fact(patient_id: str, fact_type: str, body: Dict[str, Any]):
    try:
        return repo.add_patient_fact(patient_id, fact_type, body)
    except repo.NotFound as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))


@router.delete("/patients/{patient_id}/facts/{fact_type}/{fact_id}", status_code=204)
def delete_patient_fact(patient_id: str, fact_type: str, fact_id: str):
    try:
        ok = repo.delete_patient_fact(patient_id, fact_type, fact_id)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    if not ok:
        raise HTTPException(status_code=404, detail="Fact not found.")


@router.put("/patients/{patient_id}")
def update_patient(patient_id: str, body: Dict[str, Any]):
    if not repo.get_patient(patient_id):
        raise HTTPException(status_code=404, detail=f"Patient '{patient_id}' not found.")
    return repo.upsert_patient({**body, "patient_id": patient_id})


@router.delete("/patients/{patient_id}", status_code=204)
def delete_patient(patient_id: str):
    try:
        if not repo.delete_patient(patient_id):
            raise HTTPException(status_code=404, detail=f"Patient '{patient_id}' not found.")
    except repo.Conflict as e:
        raise HTTPException(status_code=409, detail=str(e))


# ----------------------------------------------------------------------------
# Providers (for searchable dropdowns)
# ----------------------------------------------------------------------------
@router.get("/providers")
def list_providers(q: Optional[str] = None, limit: int = Query(20, ge=1, le=100)):
    return repo.providers_search(q, limit)


@router.post("/providers", status_code=201)
def create_provider(body: Dict[str, Any]):
    if not str(body.get("provider_id", "")).strip():
        raise HTTPException(status_code=422, detail="provider_id is required.")
    return repo.upsert_provider(body)


@router.put("/providers/{provider_id}")
def update_provider(provider_id: str, body: Dict[str, Any]):
    if not repo.get_provider(provider_id):
        raise HTTPException(status_code=404, detail=f"Provider '{provider_id}' not found.")
    return repo.upsert_provider({**body, "provider_id": provider_id})


# ----------------------------------------------------------------------------
# Policies (NCD / LCD / Article metadata only; full text via /api/policy/*)
# ----------------------------------------------------------------------------
@router.get("/policies")
def search_policies(
    q: Optional[str] = None,
    doc_type: Optional[str] = Query(None, description="NCD, LCD or ARTICLE"),
    hcpcs: Optional[str] = Query(None, description="Filter LCDs/Articles/NCDs that list this HCPCS code"),
    limit: int = Query(30, ge=1, le=100),
):
    db = get_ref_db()
    items: List[Dict[str, Any]] = []
    want = (doc_type or "").upper()

    hcpcs_lcd_ids: Optional[set] = None
    hcpcs_article_ids: Optional[set] = None
    if hcpcs:
        code = hcpcs.strip().upper()
        hcpcs_lcd_ids = {str(d.get("lcd_id_numeric") or d.get("lcd_id")) for d in db["lcd_hcpcs"].find({"$or": [{"hcpcs_code": code}, {"hcpcs_code.canonical_value": code}]}).limit(500)}
        hcpcs_article_ids = {str(d.get("article_id_numeric") or d.get("article_id")) for d in db["article_hcpcs"].find({"$or": [{"hcpcs_code": code}, {"hcpcs_code.canonical_value": code}]}).limit(500)}

    if want in ("", "NCD") and not hcpcs:
        query = {"$or": [{"title": _regex(q)}, {"document_display_id": _regex(q)}]} if q else {}
        for d in db["ncds"].find(query).limit(limit):
            items.append({
                "doc_type": "NCD", "id": d.get("document_display_id"), "canonical_id": (d.get("ncd_id") or {}).get("canonical_value"),
                "version": d.get("document_version"), "title": d.get("title"),
                "effective_date": d.get("effective_date"), "end_date": d.get("effective_end_date"),
                "status": None, "jurisdiction": "National", "source_file": d.get("source_file"),
            })
    if want in ("", "LCD"):
        query = {"$or": [{"title": _regex(q)}, {"display_id": _regex(q)}, {"keywords": _regex(q)}]} if q else {}
        if hcpcs_lcd_ids is not None:
            query = {"$and": [query, {"lcd_id.canonical_value": {"$in": list(hcpcs_lcd_ids)}}]} if query else {"lcd_id.canonical_value": {"$in": list(hcpcs_lcd_ids)}}
        for d in db["lcds"].find(query).limit(limit):
            cid = (d.get("lcd_id") or {}).get("canonical_value")
            if hcpcs_lcd_ids is not None and str(cid) not in hcpcs_lcd_ids:
                continue
            items.append({
                "doc_type": "LCD", "id": d.get("display_id"), "canonical_id": cid,
                "version": d.get("lcd_version"), "title": d.get("title"),
                "effective_date": d.get("effective_date") or d.get("rev_eff_date"), "end_date": d.get("retirement_date"),
                "status": d.get("status"), "jurisdiction": d.get("contractor_name_type"), "source_file": ",".join(d.get("source_files", [])),
                "url": d.get("url"),
            })
    if want in ("", "ARTICLE"):
        query = {"$or": [{"title": _regex(q)}, {"article_type_description": _regex(q)}]} if q else {}
        if hcpcs_article_ids is not None:
            query = {"$and": [query, {"article_id.canonical_value": {"$in": list(hcpcs_article_ids)}}]} if query else {"article_id.canonical_value": {"$in": list(hcpcs_article_ids)}}
        for d in db["articles"].find(query).limit(limit):
            cid = (d.get("article_id") or {}).get("canonical_value")
            if hcpcs_article_ids is not None and str(cid) not in hcpcs_article_ids:
                continue
            items.append({
                "doc_type": "ARTICLE", "id": (d.get("article_id") or {}).get("display_value") or cid, "canonical_id": cid,
                "version": d.get("article_version"), "title": d.get("title"),
                "effective_date": d.get("article_eff_date"), "end_date": d.get("article_end_date"),
                "status": d.get("status"), "jurisdiction": None, "source_file": d.get("source_file"),
            })
    return {"total": len(items[:limit]), "items": items[:limit]}


# ----------------------------------------------------------------------------
# Analytics (computed from stored records only)
# ----------------------------------------------------------------------------
def _latest_per_auth(docs: List[Dict[str, Any]], ts_field: str) -> Dict[str, Dict[str, Any]]:
    latest: Dict[str, Dict[str, Any]] = {}
    for d in docs:
        aid = d.get("authorization_id")
        if not aid:
            continue
        cur = latest.get(aid)
        if cur is None or str(d.get(ts_field) or "") > str(cur.get(ts_field) or ""):
            latest[aid] = d
    return latest


@router.get("/analytics/summary")
def analytics_summary(date_from: Optional[str] = None, date_to: Optional[str] = None):
    inp = repo.analytics_inputs()
    requests = inp["requests"]
    if date_from:
        requests = [r for r in requests if str(r.get("request_date") or "") >= date_from]
    if date_to:
        requests = [r for r in requests if str(r.get("request_date") or "") <= date_to]
    req_ids = {r.get("request_id") for r in requests}

    decisions = _latest_per_auth(inp["decisions"], "created_at")
    decisions = {k: v for k, v in decisions.items() if k in req_ids}
    evals = _latest_per_auth([dict(d, _ts=(d.get("provenance") or {}).get("evaluated_at", "")) for d in inp["evals"]], "_ts")
    evals = {k: v for k, v in evals.items() if k in req_ids}
    actions = [a for a in inp["actions"] if a.get("authorization_id") in req_ids]

    dist = Counter(d.get("recommended_disposition") for d in decisions.values())
    awaiting = len(req_ids) - len(decisions)

    # Evidence completeness = met requirements / total requirements across latest evaluations
    ratios = []
    for e in evals.values():
        s = e.get("summary") or {}
        total = s.get("requirements_total") or 0
        if total:
            ratios.append((s.get("met") or 0) / total)
    evidence_completeness = round(sum(ratios) / len(ratios), 4) if ratios else None

    # Processing time = first audit event -> decision created_at (only where both exist)
    first_evt: Dict[str, datetime] = {}
    for aid, raw in inp["first_event"].items():
        ts = _parse_ts(raw)
        if ts and aid in req_ids:
            first_evt[aid] = ts
    durations = []
    for aid, dec in decisions.items():
        t1, t0 = _parse_ts(dec.get("created_at")), first_evt.get(aid)
        if t0 and t1 and t1 >= t0:
            durations.append((t1 - t0).total_seconds())
    avg_processing = round(sum(durations) / len(durations), 1) if durations else None

    # Trends by month / week of request_date
    monthly: Dict[str, Counter] = defaultdict(Counter)
    for r in requests:
        d = str(r.get("request_date") or "")[:7]
        if len(d) == 7:
            monthly[d][(decisions.get(r.get("request_id")) or {}).get("recommended_disposition", "AWAITING_INTAKE")] += 1
    trend = [{"period": k, "total": sum(v.values()), **{d: v.get(d, 0) for d in DISPOSITIONS + ["AWAITING_INTAKE"]}} for k, v in sorted(monthly.items())]

    weekly: Dict[str, Counter] = defaultdict(Counter)
    for r in requests:
        ts = _parse_ts(str(r.get("request_date") or "")[:10] + "T00:00:00")
        if ts:
            iso = ts.isocalendar()
            weekly[f"{iso[0]}-W{iso[1]:02d}"][(decisions.get(r.get("request_id")) or {}).get("recommended_disposition", "AWAITING_INTAKE")] += 1
    trend_weekly = [{"period": k, "total": sum(v.values()), **{d: v.get(d, 0) for d in DISPOSITIONS + ["AWAITING_INTAKE"]}} for k, v in sorted(weekly.items())][-26:]

    # Procedure level
    proc: Dict[str, Counter] = defaultdict(Counter)
    for r in requests:
        code = (r.get("requested_procedure_code") or {}).get("canonical_value") or "UNKNOWN"
        proc[code][(decisions.get(r.get("request_id")) or {}).get("recommended_disposition", "AWAITING_INTAKE")] += 1
    procedures = sorted(
        [{"code": c, "total": sum(v.values()), "by_disposition": dict(v)} for c, v in proc.items()], key=lambda x: -x["total"]
    )[:15]

    # Policy matching: citations frequency
    cites: Counter = Counter()
    for d in decisions.values():
        for c in d.get("policy_citations", []) or []:
            cites[str(c).split(":")[0] + ":" + str(c).split(":")[1] if str(c).count(":") >= 1 else str(c)] += 1

    # Reviewer workload
    workload: Counter = Counter(a.get("reviewer_id") for a in actions)
    action_types: Counter = Counter(a.get("action") for a in actions)
    reviewed_ids = {a.get("authorization_id") for a in actions}
    pending_review = [aid for aid, d in decisions.items() if d.get("requires_human_review", True) and aid not in reviewed_ids]

    return {
        "date_from": date_from, "date_to": date_to,
        "total_requests": len(requests),
        "awaiting_intake": awaiting,
        "decision_distribution": {d: dist.get(d, 0) for d in DISPOSITIONS},
        "evidence_completeness": evidence_completeness,
        "evaluations_counted": len(ratios),
        "avg_processing_seconds": avg_processing,
        "processing_samples": len(durations),
        "trend_monthly": trend,
        "trend_weekly": trend_weekly,
        "procedures": procedures,
        "policy_citations": [{"citation": k, "count": v} for k, v in cites.most_common(10)],
        "reviewer_workload": [{"reviewer_id": k, "actions": v} for k, v in workload.most_common()],
        "reviewer_action_types": dict(action_types),
        "pending_review_count": len(pending_review),
        "pending_review_ids": pending_review[:50],
    }


# ----------------------------------------------------------------------------
# Notifications (derived, read-only, from persisted audit events)
# ----------------------------------------------------------------------------
@router.get("/notifications")
def list_notifications(limit: int = Query(50, ge=1, le=200)):
    return repo.list_notifications(limit)
