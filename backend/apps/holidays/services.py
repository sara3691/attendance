from datetime import date, time

from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.academics.models import ClassSection
from apps.audit.models import AuditAction
from apps.audit.services import record_audit_log
from apps.holidays.models import Holiday, HolidayType, LeaveRequest, LeaveStatus
from apps.notifications.models import NotificationCategory
from apps.notifications.services import notify_user


def _select_blocking_holiday(holidays: list[Holiday], session_start_time: time | None = None) -> Holiday | None:
    if not holidays:
        return None
    # Prefer most specific scope: class_section > department > university
    ordered = sorted(
        holidays,
        key=lambda h: (2 if h.class_section_id else (1 if h.department_id else 0)),
        reverse=True,
    )
    top = ordered[0]
    if top.holiday_type == HolidayType.SPECIAL_WORKING_DAY:
        return None
    if top.holiday_type == HolidayType.FULL_DAY:
        return top
    if session_start_time is not None:
        noon = time(12, 30)
        if top.holiday_type == HolidayType.HALF_DAY_MORNING and session_start_time < noon:
            return top
        if top.holiday_type == HolidayType.HALF_DAY_AFTERNOON and session_start_time >= noon:
            return top
        return None
    return top


def preload_holidays_by_date(*, class_section: ClassSection, dates: set[date]) -> dict[date, list[Holiday]]:
    """Preloads applicable Holiday objects grouped by date in a single SQL query."""
    if not dates:
        return {}
    dept = class_section.course.department
    qs = Holiday.objects.filter(university_id=dept.university_id, date__in=dates).filter(
        Q(class_section=class_section)
        | Q(class_section__isnull=True, department=dept)
        | Q(class_section__isnull=True, department__isnull=True)
    )
    by_date: dict[date, list[Holiday]] = {}
    for h in qs:
        by_date.setdefault(h.date, []).append(h)
    return by_date


def get_applicable_holiday(*, class_section: ClassSection, target_date: date, session_start_time: time | None = None) -> Holiday | None:
    """
    Returns an applicable Holiday blocking classes for (class_section, target_date),
    or None if classes proceed normally (including SPECIAL_WORKING_DAY).
    """
    dept = class_section.course.department
    holidays = list(
        Holiday.objects.filter(university_id=dept.university_id, date=target_date)
        .filter(
            Q(class_section=class_section)
            | Q(class_section__isnull=True, department=dept)
            | Q(class_section__isnull=True, department__isnull=True)
        )
    )
    return _select_blocking_holiday(holidays, session_start_time=session_start_time)


@transaction.atomic
def review_leave_request(*, leave_request: LeaveRequest, decision: str, reviewer, remarks: str = "", request=None) -> LeaveRequest:
    locked = LeaveRequest.objects.select_for_update().get(id=leave_request.id)
    if locked.status != LeaveStatus.PENDING:
        raise ValidationError("Only PENDING leave requests can be reviewed.")
    if decision not in (LeaveStatus.APPROVED, LeaveStatus.REJECTED):
        raise ValidationError({"decision": "Decision must be APPROVED or REJECTED."})

    locked.status = decision
    locked.reviewed_by = reviewer
    locked.reviewed_at = timezone.now()
    locked.review_remarks = remarks
    locked.save(update_fields=["status", "reviewed_by", "reviewed_at", "review_remarks", "updated_at"])

    record_audit_log(
        actor=reviewer,
        action=AuditAction.APPROVE if decision == LeaveStatus.APPROVED else AuditAction.REJECT,
        entity_type="LeaveRequest",
        entity_id=locked.id,
        after_state={"status": decision, "remarks": remarks},
        reason=remarks,
        request=request,
    )
    notify_user(
        recipient=locked.staff.user,
        title=f"Leave Request {decision}",
        message=f"Your leave ({locked.start_date} to {locked.end_date}) was {decision.lower()}.",
        category=NotificationCategory.LEAVE,
        link="/leaves",
    )
    return locked
