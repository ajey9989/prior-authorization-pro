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
        req = repo.get_request(authorization_id)
        if not req:
            return None
        pat_id = req.get("patient_id")
        pat = repo.get_patient(pat_id) or {}
        cep = repo.latest_evidence_packet(authorization_id) or {}
        route = repo.latest_ai_analysis(authorization_id, "ROUTE")
        routing = (route or {}).get("output", {}).get("routing", {}) if route else {}
        retrieved_sections = (route or {}).get("output", {}).get("retrieved_sections", []) if route else []
        eval_bundle = repo.latest_evaluation(authorization_id)
        dec_support = repo.latest_decision(authorization_id)
        dec_explanation = None
        if dec_support:
            dec_explanation = DecisionExplanationService.get_explanation(dec_support["decision_id"])
            if not dec_explanation:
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
            review_history=repo.review_history(authorization_id),
            audit_events=repo.audit_events(authorization_id),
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
