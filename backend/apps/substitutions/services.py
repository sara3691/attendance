from datetime import datetime, time

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.audit.models import AuditAction
from apps.audit.services import record_audit_log
from apps.notifications.models import NotificationCategory
from apps.notifications.services import notify_user
from apps.substitutions.models import (
    SubstituteApproval,
    SubstituteRequest,
    SubstituteRequestStatus,
)
from common.timezone import get_university_tz


@transaction.atomic
def review_substitute_request(
    *,
    sub_request: SubstituteRequest,
    decision: str,
    reviewer,
    remarks: str = "",
    request=None,
) -> SubstituteRequest:
    locked = SubstituteRequest.objects.select_for_update().select_related(
        "timetable_session", "proposed_substitute"
    ).get(id=sub_request.id)

    if locked.status != SubstituteRequestStatus.PENDING:
        raise ValidationError("Only PENDING substitute requests can be reviewed.")
    if decision not in (SubstituteRequestStatus.APPROVED, SubstituteRequestStatus.REJECTED):
        raise ValidationError({"decision": "Decision must be APPROVED or REJECTED."})

    locked.status = decision
    locked.save(update_fields=["status", "updated_at"])

    if decision == SubstituteRequestStatus.APPROVED:
        tz = get_university_tz()
        # Expires at the end of the valid academic_date in Asia/Kolkata
        expires_at = datetime.combine(locked.academic_date, time(23, 59, 59), tzinfo=tz)
        SubstituteApproval.objects.create(
            substitute_request=locked,
            approved_substitute=locked.proposed_substitute,
            approved_by=reviewer,
            timetable_session=locked.timetable_session,
            valid_date=locked.academic_date,
            period_number=locked.timetable_session.period_number,
            expires_at=expires_at,
        )

    record_audit_log(
        actor=reviewer,
        action=AuditAction.APPROVE if decision == SubstituteRequestStatus.APPROVED else AuditAction.REJECT,
        entity_type="SubstituteRequest",
        entity_id=locked.id,
        after_state={
            "status": decision,
            "timetable_session_id": str(locked.timetable_session_id),
            "academic_date": str(locked.academic_date),
            "substitute_id": str(locked.proposed_substitute_id),
        },
        reason=remarks,
        request=request,
    )
    notify_user(
        recipient=locked.requesting_staff.user,
        title=f"Substitute Request {decision}",
        message=f"Substitute request for {locked.academic_date} P{locked.timetable_session.period_number} was {decision.lower()}.",
        category=NotificationCategory.SUBSTITUTE,
        link="/leaves",
    )
    if decision == SubstituteRequestStatus.APPROVED:
        notify_user(
            recipient=locked.proposed_substitute.user,
            title="Substitute Session Assigned",
            message=f"You are approved as substitute on {locked.academic_date} P{locked.timetable_session.period_number}.",
            category=NotificationCategory.SUBSTITUTE,
            link="/attendance",
        )
    return locked


def has_valid_substitute_approval(*, staff_profile, timetable_session, academic_date) -> SubstituteApproval | None:
    """Checks for an active, unexpired substitute approval strictly for (staff, session, date)."""
    now = timezone.now()
    return SubstituteApproval.objects.filter(
        approved_substitute=staff_profile,
        timetable_session=timetable_session,
        valid_date=academic_date,
        is_used=False,
        expires_at__gte=now,
        substitute_request__status=SubstituteRequestStatus.APPROVED,
    ).first()
