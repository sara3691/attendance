from decimal import ROUND_CEILING, ROUND_FLOOR, ROUND_HALF_UP, Decimal
from typing import Any

from django.db import transaction
from django.db.models import Max, Q

from apps.academics.models import ClassSection
from apps.attendance.models import (
    AttendanceSession,
    AttendanceSessionStatus,
    AttendanceStatus,
    StudentAttendance,
)
from apps.audit.models import AuditAction
from apps.audit.services import record_audit_log
from apps.holidays.services import _select_blocking_holiday, preload_holidays_by_date
from apps.rules_engine.models import AcademicRule, RuleAssignment, RuleVersion, default_rule_config
from apps.subjects.models import Subject

ROUNDING_MAP = {
    "HALF_UP": ROUND_HALF_UP,
    "CEILING": ROUND_CEILING,
    "FLOOR": ROUND_FLOOR,
}


def apply_rounding(value: Decimal, rounding_mode: str = "HALF_UP", precision: int = 2) -> Decimal:
    if rounding_mode == "NONE":
        return value
    mode = ROUNDING_MAP.get(rounding_mode, ROUND_HALF_UP)
    quant = Decimal("1") if precision <= 0 else Decimal(f"1.{'0' * precision}")
    return value.quantize(quant, rounding=mode)


@transaction.atomic
def create_rule_version(*, academic_rule: AcademicRule, effective_from, config: dict, actor, request=None) -> RuleVersion:
    merged_config = {**default_rule_config(), **config}
    max_v = (
        RuleVersion.objects.filter(academic_rule=academic_rule).aggregate(m=Max("version_number"))["m"]
        or 0
    )
    rv = RuleVersion.objects.create(
        academic_rule=academic_rule,
        version_number=max_v + 1,
        effective_from=effective_from,
        config=merged_config,
        created_by=actor,
    )
    record_audit_log(
        actor=actor,
        action=AuditAction.CREATE,
        entity_type="RuleVersion",
        entity_id=rv.id,
        after_state={"rule": academic_rule.name, "version_number": rv.version_number, "config": merged_config},
        request=request,
    )
    return rv


def resolve_rule_version(*, class_section: ClassSection, subject: Subject | None = None) -> RuleVersion | None:
    """Resolve most specific active RuleVersion: subject > class_section > course > semester."""
    sem = class_section.semester
    ay = sem.academic_year
    qs = RuleAssignment.objects.select_related("rule_version__academic_rule").filter(
        academic_year=ay, semester=sem, is_active=True
    )

    candidates = list(
        qs.filter(
            Q(subject=subject)
            | Q(subject__isnull=True, class_section=class_section)
            | Q(subject__isnull=True, class_section__isnull=True, course=class_section.course)
            | Q(subject__isnull=True, class_section__isnull=True, course__isnull=True)
        )
    )
    if not candidates:
        return None

    def specificity(a: RuleAssignment) -> int:
        if a.subject_id:
            return 4
        if a.class_section_id:
            return 3
        if a.course_id:
            return 2
        return 1

    candidates.sort(key=specificity, reverse=True)
    return candidates[0].rule_version


def calculate_bulk_attendance_metrics(
    *,
    student_enrollments: list,
    class_section: ClassSection,
    subject: Subject | None = None,
    rule_version: RuleVersion | None = None,
    start_date=None,
    end_date=None,
) -> dict[Any, dict[str, Any]]:
    """
    Bulk-computes attendance metrics for a list of StudentEnrollments in a class section
    using 3 total SQL queries (sessions, holidays, attendance records) instead of O(N*M) queries.
    """
    if not student_enrollments:
        return {}

    cfg = {**default_rule_config(), **(rule_version.config if rule_version else {})}
    od_counts = bool(cfg.get("od_counts_as_present", True))
    exempted_treatment = cfg.get("exempted_treatment", "EXCLUDE_FROM_DENOMINATOR")
    rounding_mode = cfg.get("rounding_mode", "HALF_UP")
    precision = int(cfg.get("rounding_precision", 2))
    min_req_pct = Decimal(str(cfg.get("min_required_percentage", "75.00")))
    att_internal_max = Decimal(str(cfg.get("attendance_internal_max", "5.00")))

    sessions_qs = AttendanceSession.objects.filter(class_section=class_section)
    if subject is not None:
        sessions_qs = sessions_qs.filter(subject=subject)
    if start_date is not None:
        sessions_qs = sessions_qs.filter(academic_date__gte=start_date)
    if end_date is not None:
        sessions_qs = sessions_qs.filter(academic_date__lte=end_date)

    sessions = list(sessions_qs)
    enrollment_ids = [e.id for e in student_enrollments]

    active_dates = {
        s.academic_date for s in sessions if s.status != AttendanceSessionStatus.CANCELLED
    }
    holidays_by_date = preload_holidays_by_date(class_section=class_section, dates=active_dates)

    # Filter out cancelled and holiday-blocked sessions once for all students
    valid_sessions = []
    cancelled_excluded = 0
    holiday_excluded = 0
    for sess in sessions:
        if sess.status == AttendanceSessionStatus.CANCELLED:
            cancelled_excluded += 1
            continue
        day_holidays = holidays_by_date.get(sess.academic_date, [])
        if _select_blocking_holiday(day_holidays, session_start_time=sess.start_time):
            holiday_excluded += 1
            continue
        valid_sessions.append(sess)

    valid_session_ids = [s.id for s in valid_sessions]
    records_by_enr: dict[Any, dict[Any, str]] = {eid: {} for eid in enrollment_ids}
    if valid_session_ids:
        for enr_id, sess_id, st in StudentAttendance.objects.filter(
            student_enrollment_id__in=enrollment_ids,
            attendance_session_id__in=valid_session_ids,
        ).values_list("student_enrollment_id", "attendance_session_id", "status"):
            records_by_enr[enr_id][sess_id] = st

    results: dict[Any, dict[str, Any]] = {}
    for enr in student_enrollments:
        counts = {
            "present": 0,
            "absent": 0,
            "od": 0,
            "exempted": 0,
            "pending": 0,
            "cancelled_excluded": cancelled_excluded,
            "holiday_excluded": holiday_excluded,
        }
        enr_records = records_by_enr.get(enr.id, {})
        for sess in valid_sessions:
            st = enr_records.get(sess.id, AttendanceStatus.PENDING)
            if st == AttendanceStatus.PRESENT:
                counts["present"] += 1
            elif st == AttendanceStatus.ABSENT:
                counts["absent"] += 1
            elif st == AttendanceStatus.OD:
                counts["od"] += 1
            elif st == AttendanceStatus.EXEMPTED:
                counts["exempted"] += 1
            else:
                counts["pending"] += 1

        eligible_conducted = counts["present"] + counts["absent"] + counts["od"]
        if exempted_treatment in ("COUNT_AS_PRESENT", "INCLUDE_IN_DENOMINATOR"):
            eligible_conducted += counts["exempted"]

        eligible_attended = counts["present"] + (counts["od"] if od_counts else 0)
        if exempted_treatment == "COUNT_AS_PRESENT":
            eligible_attended += counts["exempted"]

        if eligible_conducted == 0:
            pct = None
            internal_marks = Decimal("0.00")
            is_eligible = None
        else:
            raw_pct = (Decimal(eligible_attended) / Decimal(eligible_conducted)) * Decimal("100")
            pct = apply_rounding(raw_pct, rounding_mode=rounding_mode, precision=precision)
            raw_marks = (pct / Decimal("100")) * att_internal_max
            internal_marks = apply_rounding(raw_marks, rounding_mode=rounding_mode, precision=precision)
            is_eligible = pct >= min_req_pct

        results[enr.id] = {
            "rule_version_id": str(rule_version.id) if rule_version else None,
            "counts": counts,
            "eligible_attended": eligible_attended,
            "eligible_conducted": eligible_conducted,
            "attendance_percentage": str(pct) if pct is not None else None,
            "attendance_internal_marks": str(internal_marks),
            "attendance_internal_max": str(att_internal_max),
            "min_required_percentage": str(min_req_pct),
            "is_eligible": is_eligible,
            "rounding_mode": rounding_mode,
        }
    return results


def calculate_student_attendance_metrics(
    *,
    student_enrollment,
    class_section: ClassSection,
    subject: Subject | None = None,
    rule_version: RuleVersion | None = None,
    start_date=None,
    end_date=None,
) -> dict[str, Any]:
    """
    Computes auditable period-wise attendance metrics and attendance internal marks.
    Excludes CANCELLED sessions and sessions falling on declared holidays.
    Never converts PENDING to ABSENT.
    """
    return calculate_bulk_attendance_metrics(
        student_enrollments=[student_enrollment],
        class_section=class_section,
        subject=subject,
        rule_version=rule_version,
        start_date=start_date,
        end_date=end_date,
    )[student_enrollment.id]
