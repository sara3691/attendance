from typing import Any

from apps.audit.models import AuditLog
from common.middleware import get_current_request_id


def record_audit_log(
    *,
    actor,
    action: str,
    entity_type: str,
    entity_id: Any,
    before_state: dict | None = None,
    after_state: dict | None = None,
    reason: str = "",
    request=None,
) -> AuditLog:
    ip_address = None
    if request is not None:
        forwarded = request.META.get("HTTP_X_FORWARDED_FOR")
        ip_address = forwarded.split(",")[0].strip() if forwarded else request.META.get("REMOTE_ADDR")

    return AuditLog.objects.create(
        actor=actor if (actor and getattr(actor, "is_authenticated", False)) else None,
        action=action,
        entity_type=entity_type,
        entity_id=str(entity_id),
        before_state=before_state,
        after_state=after_state,
        reason=reason,
        ip_address=ip_address,
        request_id=get_current_request_id(),
    )
