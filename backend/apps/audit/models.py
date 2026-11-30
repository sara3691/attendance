from django.conf import settings
from django.db import models

from common.models import UUIDModel


class AuditAction(models.TextChoices):
    CREATE = "CREATE", "Create"
    UPDATE = "UPDATE", "Update"
    DELETE = "DELETE", "Delete"
    LOGIN = "LOGIN", "Login"
    LOGOUT = "LOGOUT", "Logout"
    APPROVE = "APPROVE", "Approve"
    REJECT = "REJECT", "Reject"
    CORRECT_ATTENDANCE = "CORRECT_ATTENDANCE", "Correct Attendance"
    FINALIZE = "FINALIZE", "Finalize"
    RECALCULATE = "RECALCULATE", "Recalculate"
    IMPORT = "IMPORT", "Import"
    EXPORT = "EXPORT", "Export"
    PROMOTE = "PROMOTE", "Promote"


class AuditLog(UUIDModel):
    """Immutable append-only audit trail for sensitive operations."""

    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="audit_logs",
    )
    action = models.CharField(max_length=32, choices=AuditAction.choices, db_index=True)
    entity_type = models.CharField(max_length=100, db_index=True)
    entity_id = models.CharField(max_length=64, db_index=True)
    before_state = models.JSONField(null=True, blank=True)
    after_state = models.JSONField(null=True, blank=True)
    reason = models.TextField(blank=True, default="")
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    request_id = models.CharField(max_length=64, blank=True, default="", db_index=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        db_table = "audit_log"
        ordering = ["-created_at"]

    def __str__(self) -> str:
        return f"{self.action} {self.entity_type}({self.entity_id})"
