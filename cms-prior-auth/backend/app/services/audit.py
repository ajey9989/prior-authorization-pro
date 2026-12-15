import uuid
from datetime import datetime, timezone
from typing import Dict, Any, Optional, List
from app.db.repos import core as repo
from app.models.review import AuditEvent

class AuditLogService:
    @classmethod
    def log_event(cls, authorization_id: str, event_type: str, actor_id: str = "system", actor_type: str = "SYSTEM",
                  related_object_id: Optional[str] = None, metadata: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Appends an audit event (Neon `audit_logs`) and, for notable types, a notification."""
        return repo.log_audit(authorization_id, event_type, actor_id=actor_id, actor_type=actor_type,
                              related_object_id=related_object_id, metadata=metadata)

    @classmethod
    def get_events(cls, authorization_id: str) -> List[Dict[str, Any]]:
        """Gets all audit logs for a given authorization ID."""
        return repo.audit_events(authorization_id)
