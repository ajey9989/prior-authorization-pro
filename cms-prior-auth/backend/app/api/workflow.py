"""Reviewer workflow additions: case assignment, persistent notification read state, HCPCS lookup.

All writes are audited through AuditLogService. Identity (`assigned_by`, `reviewer_id`) is
overwritten from the auth token by the auth middleware when authentication is enabled.
"""
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Query, Request

from app.core.auth import auth_enabled
from app.db.connection import db_connection  # HCPCS lookup reads the CMS corpus (MongoDB)
from app.db.repos import core as repo
from app.services.audit import AuditLogService

router = APIRouter(prefix="/api", tags=["Workflow"])
ID_RE = re.compile(r"^[A-Za-z0-9_.\-@]{1,64}$")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


@router.get("/review/assignments")
def list_assignments() -> List[Dict[str, Any]]:
    return repo.list_assignments()


@router.put("/review/cases/{authorization_id}/assignment")
def assign_case(
    authorization_id: str,
    request: Request,
    assignee_id: str = Query(..., description="Reviewer ID to assign the case to"),
    note: str = Query("", max_length=1000),
    assigned_by: str = Query("demo_reviewer_1"),
):
    if not ID_RE.match(assignee_id) or not ID_RE.match(assigned_by):
        raise HTTPException(status_code=422, detail="Invalid reviewer ID format.")
    user = getattr(request.state, "user", None)
    if auth_enabled() and user and user["role"] != "ADMIN" and assignee_id != user["sub"]:
        raise HTTPException(status_code=403, detail="Only administrators can assign cases to other reviewers.")
    try:
        return repo.assign_case(authorization_id, assignee_id, assigned_by, note.strip())
    except repo.NotFound:
        raise HTTPException(status_code=404, detail=f"Authorization request '{authorization_id}' not found.")


@router.delete("/review/cases/{authorization_id}/assignment")
def unassign_case(authorization_id: str, assigned_by: str = Query("demo_reviewer_1")):
    try:
        released = repo.unassign_case(authorization_id, assigned_by)
    except repo.NotFound:
        raise HTTPException(status_code=404, detail=f"Authorization request '{authorization_id}' not found.")
    if not released:
        raise HTTPException(status_code=404, detail="This case is not assigned.")
    return {"authorization_id": authorization_id, "assignee_id": None}


@router.get("/review/cases/{authorization_id}/comments")
def get_comments(authorization_id: str):
    return repo.list_comments(authorization_id)


@router.post("/review/cases/{authorization_id}/comments", status_code=201)
def post_comment(authorization_id: str, body: str = Query(..., min_length=1, max_length=4000), reviewer_id: str = Query("demo_reviewer_1")):
    if not ID_RE.match(reviewer_id):
        raise HTTPException(status_code=422, detail="Invalid reviewer ID format.")
    try:
        return repo.add_comment(authorization_id, reviewer_id, body)
    except repo.NotFound:
        raise HTTPException(status_code=404, detail=f"Authorization request '{authorization_id}' not found.")
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))


# ---- persistent notification read state (per user) ----
@router.get("/notifications/read-state")
def get_read_state(reviewer_id: str = Query(...)):
    return {"user_id": reviewer_id, "read_up_to": repo.notification_read_state(reviewer_id) or ""}


@router.post("/notifications/read")
def mark_read(reviewer_id: str = Query(...), up_to: str = Query(..., description="ISO timestamp of the newest notification seen")):
    if not ID_RE.match(reviewer_id):
        raise HTTPException(status_code=422, detail="Invalid user ID format.")
    return {"user_id": reviewer_id, "read_up_to": repo.mark_notifications_read(reviewer_id, up_to)}


# ---- HCPCS lookup for searchable dropdowns ----
@router.get("/codes/hcpcs")
def lookup_hcpcs(q: str = Query("", max_length=10), limit: int = Query(15, ge=1, le=50)):
    """HCPCS/CPT codes that appear in ingested CMS LCD/NCD/article coding tables (not an official code set)."""
    db = db_connection.get_db()
    prefix = re.escape(q.strip().upper())
    codes: Dict[str, int] = {}
    for coll in ("lcd_hcpcs", "article_hcpcs", "ncd_hcpcs"):
        for d in db[coll].find({}, {"hcpcs_code": 1}).limit(20000):
            v = d.get("hcpcs_code")
            v = v.get("canonical_value") if isinstance(v, dict) else v
            if v and re.match(f"^{prefix}", str(v).upper()):
                codes[str(v).upper()] = codes.get(str(v).upper(), 0) + 1
    return [{"code": c, "policy_references": n} for c, n in sorted(codes.items(), key=lambda x: (-x[1], x[0]))[:limit]]
