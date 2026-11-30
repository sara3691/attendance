from django.conf import settings
from django.db import models
from django.db.models import Q

from apps.holidays.models import LeaveRequest
from apps.staff.models import StaffProfile
from apps.timetable.models import TimetableSession
from common.models import TimeStampedModel


class SubstituteRequestStatus(models.TextChoices):
    PENDING = "PENDING", "Pending"
    APPROVED = "APPROVED", "Approved"
    REJECTED = "REJECTED", "Rejected"
    EXPIRED = "EXPIRED", "Expired"


class SubstituteRequest(TimeStampedModel):
    requesting_staff = models.ForeignKey(
        StaffProfile, on_delete=models.PROTECT, related_name="substitute_requests_sent"
    )
    proposed_substitute = models.ForeignKey(
        StaffProfile, on_delete=models.PROTECT, related_name="substitute_requests_received"
    )
    timetable_session = models.ForeignKey(
        TimetableSession, on_delete=models.PROTECT, related_name="substitute_requests"
    )
    academic_date = models.DateField(db_index=True)
    reason = models.TextField()
    leave_request = models.ForeignKey(
        LeaveRequest,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="substitute_requests",
    )
    status = models.CharField(
        max_length=20,
        choices=SubstituteRequestStatus.choices,
        default=SubstituteRequestStatus.PENDING,
        db_index=True,
    )

    class Meta:
        db_table = "substitutions_request"
        ordering = ["-academic_date", "-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["timetable_session", "academic_date"],
                condition=Q(status__in=["PENDING", "APPROVED"]),
                name="uq_active_substitute_session_date",
            )
        ]

    def __str__(self) -> str:
        return f"SubReq {self.academic_date} P{self.timetable_session.period_number} ({self.status})"


class SubstituteApproval(TimeStampedModel):
    """Session-scoped, time-limited authorization for a single substitute session."""

    substitute_request = models.OneToOneField(
        SubstituteRequest, on_delete=models.CASCADE, related_name="approval"
    )
    approved_substitute = models.ForeignKey(
        StaffProfile, on_delete=models.PROTECT, related_name="substitute_approvals"
    )
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="approved_substitutions",
    )
    timetable_session = models.ForeignKey(
        TimetableSession, on_delete=models.PROTECT, related_name="substitute_approvals"
    )
    valid_date = models.DateField(db_index=True)
    period_number = models.PositiveSmallIntegerField()
    is_used = models.BooleanField(default=False)
    expires_at = models.DateTimeField()
    approved_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "substitutions_approval"
        ordering = ["-valid_date"]

    def __str__(self) -> str:
        return f"SubApproval {self.approved_substitute.employee_code} on {self.valid_date} P{self.period_number}"
