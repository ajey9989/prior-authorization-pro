import uuid
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional
from app.db.repos import core as repo
from app.models.review import AuditEvent as _AE
from app.services.audit import AuditLogService
from app.services.decision_engine import PriorAuthorizationDecisionService
from app.services.explanation import DecisionExplanationService
from app.models.review import ReviewerAction, AuditEvent, PriorAuthorizationReviewCase

class PriorAuthorizationReviewCaseService:
    @classmethod
    def get_case(cls, authorization_id: str) -> Optional[Dict[str, Any]]:
        """Packages the complete PriorAuthorizationReviewCase context from Neon."""
        from app.db.pg import session_scope
        with session_scope() as sess:  # one connection for every lookup (each Neon round trip is ~100 ms)
            req = repo.get_request(authorization_id, sess)
            if not req:
                return None
            pat_id = req.get("patient_id")
            pat = repo.get_patient(pat_id, sess) or {}
            cep = repo.latest_evidence_packet(authorization_id, sess) or {}
            route = repo.latest_ai_analysis(authorization_id, "ROUTE", sess)
            routing = (route or {}).get("output", {}).get("routing", {}) if route else {}
            retrieved_sections = (route or {}).get("output", {}).get("retrieved_sections", []) if route else []
            eval_bundle = repo.latest_evaluation(authorization_id, sess)
            dec_support = repo.latest_decision(authorization_id, sess)
            dec_explanation = repo.get_explanation(dec_support["decision_id"], sess) if dec_support else None
            history = repo.review_history(authorization_id, sess)
            audit = repo.audit_events(authorization_id, sess)
        if dec_support and not dec_explanation:
            dec_explanation = DecisionExplanationService.generate_explanation(dec_support, eval_bundle or {})
        case_data = PriorAuthorizationReviewCase(
            authorization_id=authorization_id,
            patient_summary={
                "patient_id": pat_id,
                "first_name": pat.get("first_name") or "Unknown",
                "last_name": pat.get("last_name") or "Patient",
                "dob": pat.get("dob") or "",
                "gender": pat.get("gender") or "",
                "insurance_plan": pat.get("insurance_plan") or "",
                "member_id": pat.get("member_id") or "",
                "state_code": req.get("state_code") or "",
            },
            clinical_evidence_packet=cep,
            policy_routing_result=routing,
            retrieved_policy_sections=retrieved_sections,
            evaluation_bundle=eval_bundle,
            decision_support_result=dec_support,
            decision_explanation=dec_explanation,
            review_history=history,
            audit_events=audit,
        )
        return case_data.model_dump()

    @classmethod
    def list_cases(cls) -> List[Dict[str, Any]]:
        """Queue summaries (single set-based query; no per-row lookups)."""
        return repo.list_cases()

    @classmethod
    def record_action(cls, authorization_id: str, reviewer_id: str, action: str, reason: str,
                      intended_disposition: Optional[str] = None) -> Dict[str, Any]:
        """Stores a reviewer action and its audit event atomically."""
        try:
            return repo.record_review_action(authorization_id, reviewer_id, action, reason, intended_disposition)
        except repo.NotFound as e:
            raise ValueError(str(e))
