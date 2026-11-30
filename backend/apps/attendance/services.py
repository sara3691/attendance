from datetime import date

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.accounts.models import RoleChoices
from apps.accounts.permissions import get_scoped_department_ids, get_scoped_university_ids, get_user_roles
from apps.attendance.models import (
    AttendanceCorrectionLog,
    AttendanceSession,
    AttendanceSessionStatus,
    AttendanceStatus,
    StudentAttendance,
)
from apps.audit.models import AuditAction
from apps.audit.services import record_audit_log
from apps.holidays.services import get_applicable_holiday
from apps.staff.models import StaffProfile
from apps.students.models import EnrollmentStatus, StudentEnrollment
from apps.subjects.models import StaffSubjectAssignment
from apps.substitutions.models import SubstituteApproval
from apps.substitutions.services import has_valid_substitute_approval
from apps.timetable.models import TimetableSession, TimetableStatus
from common.timezone import get_university_today


def _authorize_session_marker(*, user, timetable_session: TimetableSession, academic_date: date) -> tuple[StaffProfile | None, SubstituteApproval | None]:
    """
    Returns (staff_profile, substitute_approval_if_used) or raises PermissionDenied.
    """
    roles = get_user_roles(user)
    dept = timetable_session.timetable_version.class_section.course.department
    dept_id = dept.id

    if roles & {RoleChoices.SUPER_ADMIN, RoleChoices.UNIVERSITY_ADMIN}:
        univ_ids = get_scoped_university_ids(user)
        if univ_ids is not None and dept.university_id not in univ_ids:
            raise PermissionDenied("Cannot manage attendance for another university.")
        return StaffProfile.objects.filter(user=user).first(), None

    if RoleChoices.DEPARTMENT_ADMIN in roles:
        dept_ids = get_scoped_department_ids(user)
        if dept_ids is None or dept_id in dept_ids:
            return StaffProfile.objects.filter(user=user).first(), None

    staff_profile = StaffProfile.objects.filter(user=user, is_active=True).first()
    if not staff_profile:
        raise PermissionDenied("No active staff profile found for your account.")

    # Direct scheduled staff or assigned staff for this class+subject
    is_assigned = (
        timetable_session.staff_id == staff_profile.id
        or StaffSubjectAssignment.objects.filter(
            staff=staff_profile,
            class_section=timetable_session.timetable_version.class_section,
            subject=timetable_session.subject,
            is_active=True,
        ).exists()
    )
    if is_assigned:
        return staff_profile, None

    # Check exact single-session substitute approval
    approval = has_valid_substitute_approval(
        staff_profile=staff_profile,
        timetable_session=timetable_session,
        academic_date=academic_date,
    )
    if approval:
        return staff_profile, approval

    raise PermissionDenied(
        "You are not assigned to this class and subject, nor do you have an approved substitute assignment for this session."
    )


@transaction.atomic
def open_attendance_session(*, timetable_session: TimetableSession, user, academic_date: date | None = None) -> AttendanceSession:
    if timetable_session.is_break or not timetable_session.subject_id or not timetable_session.staff_id:
        raise ValidationError("Cannot mark attendance for a break period.")

    if timetable_session.timetable_version.status != TimetableStatus.PUBLISHED:
        raise ValidationError("Attendance can only be opened for a PUBLISHED timetable session.")

    target_date = academic_date or get_university_today()
    cls = timetable_session.timetable_version.class_section

    holiday = get_applicable_holiday(
        class_section=cls,
        target_date=target_date,
        session_start_time=timetable_session.start_time,
    )
    if holiday:
        raise ValidationError(
            f"Cannot open attendance on {target_date}: declared holiday '{holiday.title}' ({holiday.holiday_type})."
        )

    _authorize_session_marker(user=user, timetable_session=timetable_session, academic_date=target_date)

    existing = (
        AttendanceSession.objects.select_for_update()
        .filter(
            class_section=cls,
            academic_date=target_date,
            period_number=timetable_session.period_number,
        )
        .exclude(status=AttendanceSessionStatus.CANCELLED)
        .first()
    )
    if existing:
        if existing.status in (AttendanceSessionStatus.SUBMITTED, AttendanceSessionStatus.LOCKED):
            raise ValidationError("Attendance for this class, date, and period has already been submitted.")
        return existing

    session = AttendanceSession.objects.create(
        timetable_session=timetable_session,
        timetable_version=timetable_session.timetable_version,
        class_section=cls,
        subject=timetable_session.subject,
        scheduled_staff=timetable_session.staff,
        academic_date=target_date,
        period_number=timetable_session.period_number,
        start_time=timetable_session.start_time,
        end_time=timetable_session.end_time,
        status=AttendanceSessionStatus.PENDING,
    )

    enrollments = StudentEnrollment.objects.filter(
        class_section=cls, status=EnrollmentStatus.ACTIVE
    ).order_by("roll_number", "student__registration_number")

    StudentAttendance.objects.bulk_create(
        [
            StudentAttendance(
                attendance_session=session,
                student_enrollment=enr,
                status=AttendanceStatus.PENDING,
            )
            for enr in enrollments
        ]
    )
    return session


@transaction.atomic
def submit_attendance_session(
    *,
    session: AttendanceSession,
    records: list[dict],
    user,
    lock_immediately: bool = True,
    request=None,
) -> AttendanceSession:
    locked_session = AttendanceSession.objects.select_for_update().select_related(
        "timetable_session__timetable_version__class_section__course"
    ).get(id=session.id)

    if locked_session.status != AttendanceSessionStatus.PENDING:
        raise ValidationError(
            f"Duplicate or invalid submission: session is already {locked_session.status}."
        )

    if locked_session.timetable_session is None:
        raise ValidationError("Session has no linked timetable reference for marker authorization.")

    staff_profile, sub_approval = _authorize_session_marker(
        user=user,
        timetable_session=locked_session.timetable_session,
        academic_date=locked_session.academic_date,
    )

    existing_records = {
        str(r.student_enrollment_id): r
        for r in locked_session.records.select_for_update().all()
    }
    if not records:
        raise ValidationError({"records": "Attendance records list cannot be empty."})

    seen_enrollments: set[str] = set()
    now = timezone.now()
    for item in records:
        enr_id = str(item["student_enrollment"])
        if enr_id in seen_enrollments:
            raise ValidationError("Duplicate student_enrollment in attendance submission.")
        seen_enrollments.add(enr_id)

        rec = existing_records.get(enr_id)
        if not rec:
            raise ValidationError(f"Student enrollment {enr_id} is not part of this session roster.")

        rec.status = item["status"]
        rec.remarks = item.get("remarks", "")
        rec.marked_by = user
        rec.marked_at = now
        rec.save(update_fields=["status", "remarks", "marked_by", "marked_at", "updated_at"])

    locked_session.marked_by_staff = staff_profile
    locked_session.submitted_at = now
    if lock_immediately:
        locked_session.status = AttendanceSessionStatus.LOCKED
        locked_session.locked_at = now
    else:
        locked_session.status = AttendanceSessionStatus.SUBMITTED
    locked_session.save()

    # Consume one-time session-scoped substitute permission
    if sub_approval:
        sub_approval.is_used = True
        sub_approval.save(update_fields=["is_used", "updated_at"])

    record_audit_log(
        actor=user,
        action=AuditAction.CREATE,
        entity_type="AttendanceSession",
        entity_id=locked_session.id,
        after_state={
            "status": locked_session.status,
            "academic_date": str(locked_session.academic_date),
            "period_number": locked_session.period_number,
            "records_submitted": len(records),
            "via_substitute": bool(sub_approval),
        },
        request=request,
    )
    return locked_session


@transaction.atomic
def correct_attendance_records(
    *,
    session: AttendanceSession,
    corrections: list[dict],
    reason: str,
    actor,
    request=None,
) -> AttendanceSession:
    if not reason or not reason.strip():
        raise ValidationError({"reason": "A mandatory reason is required for attendance correction."})

    locked_session = AttendanceSession.objects.select_for_update().get(id=session.id)
    if locked_session.status == AttendanceSessionStatus.CANCELLED:
        raise ValidationError("Cannot correct records of a CANCELLED session.")

    records_map = {
        str(r.student_enrollment_id): r
        for r in locked_session.records.select_for_update().all()
    }

    changes: list[dict] = []
    for item in corrections:
        enr_id = str(item["student_enrollment"])
        rec = records_map.get(enr_id)
        if not rec:
            raise ValidationError(f"Student enrollment {enr_id} not found in session.")
        prev = rec.status
        new_st = item["status"]
        if prev == new_st:
            continue
        AttendanceCorrectionLog.objects.create(
            student_attendance=rec,
            previous_status=prev,
            new_status=new_st,
            reason=reason.strip(),
            corrected_by=actor,
        )
        rec.status = new_st
        rec.remarks = item.get("remarks", rec.remarks)
        rec.save(update_fields=["status", "remarks", "updated_at"])
        changes.append({"student_enrollment": enr_id, "from": prev, "to": new_st})

    record_audit_log(
        actor=actor,
        action=AuditAction.CORRECT_ATTENDANCE,
        entity_type="AttendanceSession",
        entity_id=locked_session.id,
        after_state={"changes": changes},
        reason=reason.strip(),
        request=request,
    )
    return locked_session


@transaction.atomic
def cancel_attendance_session(*, session: AttendanceSession, reason: str, actor, request=None) -> AttendanceSession:
    if not reason or not reason.strip():
        raise ValidationError({"cancellation_reason": "Cancellation reason is required."})
    locked = AttendanceSession.objects.select_for_update().get(id=session.id)
    if locked.status == AttendanceSessionStatus.CANCELLED:
        raise ValidationError("Session is already cancelled.")
    prev_status = locked.status
    locked.status = AttendanceSessionStatus.CANCELLED
    locked.cancellation_reason = reason.strip()
    locked.save(update_fields=["status", "cancellation_reason", "updated_at"])

    record_audit_log(
        actor=actor,
        action=AuditAction.UPDATE,
        entity_type="AttendanceSession",
        entity_id=locked.id,
        before_state={"status": prev_status},
        after_state={"status": AttendanceSessionStatus.CANCELLED},
        reason=reason.strip(),
        request=request,
    )
    return locked
