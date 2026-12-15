from fastapi import APIRouter, HTTPException, Query
from typing import List, Optional, Dict, Any
from app.db.repos import core as repo
from app.db.pg import DatabaseNotConfigured
from app.models.patient import PatientPriorAuthRequest, ClinicalEvidencePacket
from app.services.prior_auth_intake import PriorAuthorizationIntakeService

router = APIRouter(prefix="/api/prior-auth", tags=["Prior Authorization Intake"])

@router.get("", response_model=List[Dict[str, Any]])
def list_requests():
    """List all available prior authorization requests."""
    try:
        return PriorAuthorizationIntakeService.list_authorization_requests()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.get("/{authorization_id}", response_model=Dict[str, Any])
def get_request(authorization_id: str):
    """Retrieve detailed properties of a single prior authorization request."""
    try:
        req = PriorAuthorizationIntakeService.get_authorization_request(authorization_id)
        if not req:
            raise HTTPException(status_code=404, detail=f"Request ID '{authorization_id}' not found.")
        return req
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.post("", response_model=Dict[str, Any])
def create_request(request: PatientPriorAuthRequest):
    """Create and submit a new prior authorization request (Neon PostgreSQL, one transaction)."""
    try:
        doc = repo.create_request(request.model_dump())
        repo.log_audit(request.authorization_id, "REQUEST_CREATED", actor_type="USER", actor_id="api", metadata={"source": request.source})
        return doc
    except repo.Conflict as e:
        raise HTTPException(status_code=400, detail=str(e))
    except repo.NotFound as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except DatabaseNotConfigured:
        raise HTTPException(status_code=503, detail="Database is not configured.")
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to save request.")


@router.post("/{authorization_id}/build-evidence", response_model=Dict[str, Any])
def build_evidence(
    authorization_id: str,
    override_state: Optional[str] = Query(None, description="Optional state code override"),
    override_date: Optional[str] = Query(None, description="Optional date override")
):
    """Compile structured and unstructured clinical facts into a ClinicalEvidencePacket."""
    try:
        res = PriorAuthorizationIntakeService.compile_evidence_packet(
            request_id=authorization_id,
            override_state=override_state,
            override_date=override_date
        )
        return {
            "evidence_packet": res["packet"].model_dump(),
            "provider": res["provider"]
        }
    except ValueError as ve:
        raise HTTPException(status_code=404, detail=str(ve))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/{authorization_id}/route-and-retrieve", response_model=Dict[str, Any])
def route_and_retrieve(
    authorization_id: str,
    override_state: Optional[str] = Query(None, description="Optional state code override"),
    override_date: Optional[str] = Query(None, description="Optional date override")
):
    """Runs the prior auth combined intake routing and policy retrieval workflow."""
    try:
        res = PriorAuthorizationIntakeService.execute_route_and_retrieve(
            request_id=authorization_id,
            override_state=override_state,
            override_date=override_date
        )
        # Convert Pydantic schemas to dict for JSON serialization
        if hasattr(res["clinical_evidence_packet"], "model_dump"):
            res["clinical_evidence_packet"] = res["clinical_evidence_packet"].model_dump()
        if hasattr(res["policy_routing"], "model_dump"):
            res["policy_routing"] = res["policy_routing"].model_dump()
            
        from bson import ObjectId
        def clean_db_objects(val: Any) -> Any:
            if isinstance(val, dict):
                return {k: clean_db_objects(v) for k, v in val.items()}
            elif isinstance(val, list):
                return [clean_db_objects(x) for x in val]
            elif isinstance(val, ObjectId):
                return str(val)
            return val
            
        return clean_db_objects(res)
    except ValueError as ve:
        raise HTTPException(status_code=404, detail=str(ve))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

from datetime import datetime, timezone
