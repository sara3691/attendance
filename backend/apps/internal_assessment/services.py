from decimal import Decimal
from typing import Any

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.accounts.models import RoleChoices
from apps.accounts.permissions import get_scoped_department_ids, get_scoped_university_ids, get_user_roles
from apps.audit.models import AuditAction
from apps.audit.services import record_audit_log
from apps.internal_assessment.models import (
    AssessmentCycleStatus,
    AssessmentTest,
    FinalizedResult,
    InternalAssessmentCycle,
    MarkCorrectionLog,
    StudentTestMark,
    TestMarkStatus,
)
from apps.rules_engine.models import RuleVersion, default_rule_config
from apps.rules_engine.services import apply_rounding, calculate_bulk_attendance_metrics
from apps.students.models import EnrollmentStatus, StudentEnrollment
from apps.subjects.models import StaffSubjectAssignment


def authorize_assessment_marker(*, user, cycle: InternalAssessmentCycle) -> None:
    roles = get_user_roles(user)
    dept = cycle.class_section.course.department
    if roles & {RoleChoices.SUPER_ADMIN, RoleChoices.UNIVERSITY_ADMIN}:
        univ_ids = get_scoped_university_ids(user)
        if univ_ids is not None and dept.university_id not in univ_ids:
            raise PermissionDenied("Cannot manage internal assessment marks for another university.")
        return
    if RoleChoices.DEPARTMENT_ADMIN in roles:
        dept_ids = get_scoped_department_ids(user)
        if dept_ids is None or dept.id in dept_ids:
            return
    if StaffSubjectAssignment.objects.filter(
        staff__user=user,
        class_section=cycle.class_section,
        subject=cycle.subject,
        is_active=True,
    ).exists():
        return
    raise PermissionDenied("You are not assigned to manage internal assessment marks for this class and subject.")


@transaction.atomic
def create_assessment_cycle(
    *,
    class_section,
    subject,
    rule_version: RuleVersion,
    name: str,
    test1_name: str | None = None,
    test1_max_marks: Decimal | None = None,
    test2_name: str | None = None,
    test2_max_marks: Decimal | None = None,
    actor=None,
    request=None,
) -> InternalAssessmentCycle:
    if subject.course_id != class_section.course_id or subject.semester_id != class_section.semester_id:
        raise ValidationError({"subject": "Subject must match the class section's course and semester."})

    cfg = {**default_rule_config(), **(rule_version.config or {})}
    t1_name = test1_name or cfg.get("test1_name", "Internal Test 1")
    t1_max = Decimal(str(test1_max_marks if test1_max_marks is not None else cfg.get("test1_max_marks", "50.00")))
    t2_name = test2_name or cfg.get("test2_name", "Internal Test 2")
    t2_max = Decimal(str(test2_max_marks if test2_max_marks is not None else cfg.get("test2_max_marks", "50.00")))

    cycle = InternalAssessmentCycle.objects.create(
        academic_year=class_section.semester.academic_year,
        semester=class_section.semester,
        class_section=class_section,
        subject=subject,
        rule_version=rule_version,
        name=name.strip(),
        status=AssessmentCycleStatus.OPEN,
    )
    test1 = AssessmentTest.objects.create(cycle=cycle, test_number=1, name=t1_name, max_marks=t1_max)
    test2 = AssessmentTest.objects.create(cycle=cycle, test_number=2, name=t2_name, max_marks=t2_max)

    enrollments = list(StudentEnrollment.objects.filter(class_section=class_section, status=EnrollmentStatus.ACTIVE))
    marks_to_create = []
    for enr in enrollments:
        marks_to_create.append(StudentTestMark(assessment_test=test1, student_enrollment=enr, status=TestMarkStatus.MISSING))
        marks_to_create.append(StudentTestMark(assessment_test=test2, student_enrollment=enr, status=TestMarkStatus.MISSING))
    StudentTestMark.objects.bulk_create(marks_to_create)

    record_audit_log(
        actor=actor,
        action=AuditAction.CREATE,
        entity_type="InternalAssessmentCycle",
        entity_id=cycle.id,
        after_state={"name": cycle.name, "rule_version_id": str(rule_version.id)},
        request=request,
    )
    return cycle


@transaction.atomic
def save_test_marks(*, cycle: InternalAssessmentCycle, entries: list[dict], user, request=None) -> InternalAssessmentCycle:
    locked_cycle = InternalAssessmentCycle.objects.select_for_update().get(id=cycle.id)
    if locked_cycle.status == AssessmentCycleStatus.FINALIZED:
        raise ValidationError("Cannot edit marks directly on a FINALIZED assessment cycle. Use audited mark correction.")
    authorize_assessment_marker(user=user, cycle=locked_cycle)

    tests_by_id = {str(t.id): t for t in locked_cycle.tests.all()}
    for item in entries:
        test_id = str(item["assessment_test"])
        test = tests_by_id.get(test_id)
        if not test:
            raise ValidationError(f"AssessmentTest {test_id} does not belong to this cycle.")

        enr_id = item["student_enrollment"]
        st = item["status"]
        obtained = item.get("obtained_marks")

        if st == TestMarkStatus.SCORED:
            if obtained is None:
                raise ValidationError("obtained_marks is required when status is SCORED.")
            obtained_dec = Decimal(str(obtained))
            if obtained_dec < Decimal("0") or obtained_dec > test.max_marks:
                raise ValidationError(
                    f"obtained_marks ({obtained_dec}) must be between 0 and {test.max_marks} for {test.name}."
                )
        else:
            obtained_dec = None

        mark_obj, _ = StudentTestMark.objects.get_or_create(
            assessment_test=test,
            student_enrollment_id=enr_id,
            defaults={"status": st, "obtained_marks": obtained_dec, "entered_by": user},
        )
        mark_obj.status = st
        mark_obj.obtained_marks = obtained_dec
        mark_obj.entered_by = user
        mark_obj.save(update_fields=["status", "obtained_marks", "entered_by", "updated_at"])

    return locked_cycle


@transaction.atomic
def correct_test_mark(
    *,
    cycle: InternalAssessmentCycle,
    assessment_test_id,
    student_enrollment_id,
    new_status: str,
    new_marks: Decimal | None,
    reason: str,
    actor,
    request=None,
) -> StudentTestMark:
    if not reason or not reason.strip():
        raise ValidationError({"reason": "Mandatory reason is required for mark correction."})
    test = AssessmentTest.objects.filter(id=assessment_test_id, cycle=cycle).first()
    if not test:
        raise ValidationError("AssessmentTest does not belong to this cycle.")
    mark = StudentTestMark.objects.select_for_update().filter(
        assessment_test=test, student_enrollment_id=student_enrollment_id
    ).first()
    if not mark:
        raise ValidationError("StudentTestMark record not found.")

    if new_status == TestMarkStatus.SCORED:
        if new_marks is None or new_marks < Decimal("0") or new_marks > test.max_marks:
            raise ValidationError(f"new_marks must be between 0 and {test.max_marks}.")
    else:
        new_marks = None

    MarkCorrectionLog.objects.create(
        student_test_mark=mark,
        previous_status=mark.status,
        previous_marks=mark.obtained_marks,
        new_status=new_status,
        new_marks=new_marks,
        reason=reason.strip(),
        corrected_by=actor,
    )
    mark.status = new_status
    mark.obtained_marks = new_marks
    mark.save(update_fields=["status", "obtained_marks", "updated_at"])

    record_audit_log(
        actor=actor,
        action=AuditAction.UPDATE,
        entity_type="StudentTestMark",
        entity_id=mark.id,
        after_state={"status": new_status, "marks": str(new_marks) if new_marks is not None else None},
        reason=reason.strip(),
        request=request,
    )
    return mark


def _evaluate_single_test_percentage(
    *, mark: StudentTestMark | None, test: AssessmentTest, cfg: dict
) -> tuple[Decimal | None, str | None]:
    """
    Returns (normalized_percentage_or_None, blocking_reason_or_None).
    Never silently treats MISSING or PENDING as 0.
    """
    if mark is None or mark.status in (TestMarkStatus.MISSING, TestMarkStatus.PENDING):
        return None, f"Test {test.test_number} ({test.name}) is {mark.status if mark else 'MISSING'}."

    if mark.status == TestMarkStatus.SCORED:
        if mark.obtained_marks is None:
            return None, f"Test {test.test_number} has SCORED status without marks."
        pct = (mark.obtained_marks / test.max_marks) * Decimal("100")
        return pct, None

    if mark.status == TestMarkStatus.ABSENT:
        absent_policy = cfg.get("absent_policy", "TREAT_AS_ZERO")
        if absent_policy == "TREAT_AS_ZERO":
            return Decimal("0"), None
        return None, None

    if mark.status == TestMarkStatus.EXEMPTED:
        return None, None

    return None, f"Unsupported mark status {mark.status}"


def compute_best_of_two_preview(
    *, cycle: InternalAssessmentCycle, rule_version: RuleVersion | None = None
) -> dict[str, Any]:
    rv = rule_version or cycle.rule_version
    cfg = {**default_rule_config(), **(rv.config or {})}
    rounding_mode = cfg.get("rounding_mode", "HALF_UP")
    precision = int(cfg.get("rounding_precision", 2))
    assessment_max = Decimal(str(cfg.get("assessment_internal_max", "5.00")))

    tests = {t.test_number: t for t in cycle.tests.all()}
    t1 = tests.get(1)
    t2 = tests.get(2)
    if not t1 or not t2:
        raise ValidationError("Internal assessment cycle must have exactly 2 tests (Test 1 and Test 2).")

    enrollments = list(
        StudentEnrollment.objects.select_related("student")
        .filter(class_section=cycle.class_section, status=EnrollmentStatus.ACTIVE)
        .order_by("roll_number", "student__registration_number")
    )

    t1_marks = {m.student_enrollment_id: m for m in t1.marks.all()}
    t2_marks = {m.student_enrollment_id: m for m in t2.marks.all()}
    bulk_att = calculate_bulk_attendance_metrics(
        student_enrollments=enrollments,
        class_section=cycle.class_section,
        subject=cycle.subject,
        rule_version=rv,
    )

    rows: list[dict] = []
    blocking_issues: list[str] = []

    for enr in enrollments:
        m1 = t1_marks.get(enr.id)
        m2 = t2_marks.get(enr.id)

        p1_raw, err1 = _evaluate_single_test_percentage(mark=m1, test=t1, cfg=cfg)
        p2_raw, err2 = _evaluate_single_test_percentage(mark=m2, test=t2, cfg=cfg)

        if err1:
            blocking_issues.append(f"{enr.student.registration_number}: {err1}")
        if err2:
            blocking_issues.append(f"{enr.student.registration_number}: {err2}")

        p1 = apply_rounding(p1_raw, rounding_mode=rounding_mode, precision=precision) if p1_raw is not None else None
        p2 = apply_rounding(p2_raw, rounding_mode=rounding_mode, precision=precision) if p2_raw is not None else None

        candidates: list[tuple[int, Decimal]] = []
        if p1_raw is not None:
            candidates.append((1, p1_raw))
        if p2_raw is not None:
            candidates.append((2, p2_raw))

        if candidates:
            # Pick highest normalized percentage (compare raw normalized values!)
            best_test_num, best_raw_pct = max(candidates, key=lambda x: x[1])
            best_pct = apply_rounding(best_raw_pct, rounding_mode=rounding_mode, precision=precision)
            raw_assessment_marks = (best_raw_pct / Decimal("100")) * assessment_max
            assessment_marks = apply_rounding(raw_assessment_marks, rounding_mode=rounding_mode, precision=precision)
        else:
            best_test_num = None
            best_pct = None
            assessment_marks = Decimal("0.00")

        att_metrics = bulk_att[enr.id]
        att_marks = Decimal(att_metrics["attendance_internal_marks"])
        total_marks = apply_rounding(att_marks + assessment_marks, rounding_mode=rounding_mode, precision=precision)

        rows.append(
            {
                "student_enrollment": str(enr.id),
                "registration_number": enr.student.registration_number,
                "full_name": enr.student.full_name,
                "test1_status": m1.status if m1 else TestMarkStatus.MISSING,
                "test1_obtained": str(m1.obtained_marks) if (m1 and m1.obtained_marks is not None) else None,
                "test1_max": str(t1.max_marks),
                "test1_percentage": str(p1) if p1 is not None else None,
                "test2_status": m2.status if m2 else TestMarkStatus.MISSING,
                "test2_obtained": str(m2.obtained_marks) if (m2 and m2.obtained_marks is not None) else None,
                "test2_max": str(t2.max_marks),
                "test2_percentage": str(p2) if p2 is not None else None,
                "selected_test_number": best_test_num,
                "best_of_two_percentage": str(best_pct) if best_pct is not None else None,
                "assessment_internal_marks": str(assessment_marks),
                "attendance_percentage": att_metrics["attendance_percentage"],
                "attendance_internal_marks": att_metrics["attendance_internal_marks"],
                "attendance_is_eligible": att_metrics["is_eligible"],
                "attendance_details": att_metrics,
                "total_internal_marks": str(total_marks),
            }
        )

    return {
        "cycle_id": str(cycle.id),
        "rule_version_id": str(rv.id),
        "blocking_issues": blocking_issues,
        "rows": rows,
    }


@transaction.atomic
def finalize_assessment_cycle(*, cycle: InternalAssessmentCycle, actor, request=None) -> list[FinalizedResult]:
    locked_cycle = InternalAssessmentCycle.objects.select_for_update().get(id=cycle.id)
    if locked_cycle.status == AssessmentCycleStatus.FINALIZED:
        raise ValidationError("Assessment cycle is already FINALIZED.")

    preview = compute_best_of_two_preview(cycle=locked_cycle)
    if preview["blocking_issues"]:
        raise ValidationError(
            {
                "blocking_issues": preview["blocking_issues"][:10],
                "detail": "Cannot finalize cycle while students have MISSING or PENDING test marks.",
            }
        )

    now = timezone.now()
    saved: list[FinalizedResult] = []
    for row in preview["rows"]:
        res, _ = FinalizedResult.objects.update_or_create(
            cycle=locked_cycle,
            student_enrollment_id=row["student_enrollment"],
            defaults={
                "rule_version": locked_cycle.rule_version,
                "attendance_percentage": Decimal(row["attendance_percentage"]) if row["attendance_percentage"] is not None else None,
                "attendance_internal_marks": Decimal(row["attendance_internal_marks"]),
                "test1_percentage": Decimal(row["test1_percentage"]) if row["test1_percentage"] is not None else None,
                "test2_percentage": Decimal(row["test2_percentage"]) if row["test2_percentage"] is not None else None,
                "best_of_two_percentage": Decimal(row["best_of_two_percentage"]) if row["best_of_two_percentage"] is not None else None,
                "selected_test_number": row["selected_test_number"],
                "assessment_internal_marks": Decimal(row["assessment_internal_marks"]),
                "total_internal_marks": Decimal(row["total_internal_marks"]),
                "calculation_snapshot": row,
                "finalized_by": actor,
                "finalized_at": now,
            },
        )
        saved.append(res)

    locked_cycle.status = AssessmentCycleStatus.FINALIZED
    locked_cycle.save(update_fields=["status", "updated_at"])

    record_audit_log(
        actor=actor,
        action=AuditAction.FINALIZE,
        entity_type="InternalAssessmentCycle",
        entity_id=locked_cycle.id,
        after_state={"finalized_count": len(saved), "rule_version_id": str(locked_cycle.rule_version_id)},
        request=request,
    )
    return saved


@transaction.atomic
def recalculate_finalized_cycle(
    *,
    cycle: InternalAssessmentCycle,
    target_rule_version: RuleVersion,
    reason: str,
    actor,
    request=None,
) -> list[FinalizedResult]:
    if not reason or not reason.strip():
        raise ValidationError({"reason": "Mandatory reason is required for authorized recalculation."})

    locked_cycle = InternalAssessmentCycle.objects.select_for_update().get(id=cycle.id)
    prev_rule_id = str(locked_cycle.rule_version_id)
    locked_cycle.rule_version = target_rule_version
    locked_cycle.save(update_fields=["rule_version", "updated_at"])

    preview = compute_best_of_two_preview(cycle=locked_cycle, rule_version=target_rule_version)
    now = timezone.now()
    updated: list[FinalizedResult] = []
    for row in preview["rows"]:
        res, _ = FinalizedResult.objects.update_or_create(
            cycle=locked_cycle,
            student_enrollment_id=row["student_enrollment"],
            defaults={
                "rule_version": target_rule_version,
                "attendance_percentage": Decimal(row["attendance_percentage"]) if row["attendance_percentage"] is not None else None,
                "attendance_internal_marks": Decimal(row["attendance_internal_marks"]),
                "test1_percentage": Decimal(row["test1_percentage"]) if row["test1_percentage"] is not None else None,
                "test2_percentage": Decimal(row["test2_percentage"]) if row["test2_percentage"] is not None else None,
                "best_of_two_percentage": Decimal(row["best_of_two_percentage"]) if row["best_of_two_percentage"] is not None else None,
                "selected_test_number": row["selected_test_number"],
                "assessment_internal_marks": Decimal(row["assessment_internal_marks"]),
                "total_internal_marks": Decimal(row["total_internal_marks"]),
                "calculation_snapshot": row,
                "finalized_by": actor,
                "finalized_at": now,
            },
        )
        updated.append(res)

    record_audit_log(
        actor=actor,
        action=AuditAction.RECALCULATE,
        entity_type="InternalAssessmentCycle",
        entity_id=locked_cycle.id,
        before_state={"rule_version_id": prev_rule_id},
        after_state={"rule_version_id": str(target_rule_version.id), "recalculated_count": len(updated)},
        reason=reason.strip(),
        request=request,
    )
    return updated
