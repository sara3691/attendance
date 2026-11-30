from collections import defaultdict
from datetime import date
from typing import Any

from django.db.models import Count, Exists, OuterRef, Q
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.academics.models import ClassSection
from apps.accounts.models import RoleChoices
from apps.accounts.permissions import (
    get_scoped_department_ids,
    get_scoped_university_ids,
    get_user_roles,
)
from apps.attendance.models import (
    AttendanceSession,
    AttendanceSessionStatus,
    AttendanceStatus,
    StudentAttendance,
)
from apps.audit.models import AuditLog
from apps.departments.models import Department
from apps.holidays.models import LeaveRequest, LeaveStatus
from apps.imports.models import ExcelImportJob
from apps.internal_assessment.models import (
    InternalAssessmentCycle,
)
from apps.internal_assessment.services import compute_best_of_two_preview
from apps.rules_engine.services import calculate_bulk_attendance_metrics, resolve_rule_version
from apps.staff.models import StaffProfile
from apps.students.models import EnrollmentStatus, Student, StudentEnrollment
from apps.subjects.models import StaffSubjectAssignment, Subject
from apps.substitutions.models import SubstituteRequest, SubstituteRequestStatus
from apps.timetable.models import TimetableSession, TimetableStatus
from common.timezone import get_university_today


def get_dashboard_summary(*, user) -> dict[str, Any]:
    today = get_university_today()
    roles = get_user_roles(user)

    if roles == {RoleChoices.TEACHING_STAFF}:
        staff = StaffProfile.objects.filter(user=user).first()
        assignments = StaffSubjectAssignment.objects.filter(staff=staff, is_active=True) if staff else StaffSubjectAssignment.objects.none()
        assigned_classes = assignments.values("class_section_id").distinct().count()
        assigned_subjects = assignments.values("subject_id").distinct().count()

        today_weekday = today.weekday()
        tt_sessions = list(
            TimetableSession.objects.select_related(
                "timetable_version__class_section__course", "subject"
            )
            .filter(
                timetable_version__status=TimetableStatus.PUBLISHED,
                staff=staff,
                day_of_week=today_weekday,
                is_break=False,
            )
            .order_by("period_number")
        ) if staff else []

        opened_today = {
            s.timetable_session_id: s.status
            for s in AttendanceSession.objects.filter(
                academic_date=today,
                timetable_session_id__in=[t.id for t in tt_sessions],
            )
        }

        todays_timetable = [
            {
                "timetable_session_id": str(t.id),
                "period_number": t.period_number,
                "start_time": str(t.start_time)[:5],
                "end_time": str(t.end_time)[:5],
                "subject_code": t.subject.code if t.subject else "",
                "subject_name": t.subject.name if t.subject else "",
                "class_section": f"{t.timetable_version.class_section.course.code} {t.timetable_version.class_section.name}",
                "attendance_status": opened_today.get(t.id, "NOT_OPENED"),
            }
            for t in tt_sessions
        ]
        pending_tasks = [t for t in todays_timetable if t["attendance_status"] in ("NOT_OPENED", "PENDING")]

        my_leaves = list(
            LeaveRequest.objects.filter(staff=staff).values("id", "start_date", "end_date", "status", "reason")[:5]
        ) if staff else []
        my_subs = list(
            SubstituteRequest.objects.filter(
                Q(requesting_staff=staff) | Q(proposed_substitute=staff)
            ).values("id", "academic_date", "status", "reason")[:5]
        ) if staff else []

        return {
            "role_view": "STAFF",
            "date": str(today),
            "assigned_classes_count": assigned_classes,
            "assigned_subjects_count": assigned_subjects,
            "todays_timetable": todays_timetable,
            "attendance_tasks": pending_tasks,
            "my_leaves": my_leaves,
            "my_substitutions": my_subs,
        }

    # Admin Dashboard (Super, University, or Department Admin scoped)
    univ_ids = get_scoped_university_ids(user)
    dept_ids = get_scoped_department_ids(user)

    students_qs = Student.objects.all()
    staff_qs = StaffProfile.objects.all()
    depts_qs = Department.objects.all()
    classes_qs = ClassSection.objects.filter(is_active=True)
    sessions_qs = AttendanceSession.objects.filter(academic_date=today)
    records_qs = StudentAttendance.objects.all()
    leaves_qs = LeaveRequest.objects.filter(status=LeaveStatus.PENDING)
    subs_qs = SubstituteRequest.objects.filter(status=SubstituteRequestStatus.PENDING)
    imports_qs = ExcelImportJob.objects.all()

    if univ_ids is not None:
        students_qs = students_qs.filter(university_id__in=univ_ids)
        staff_qs = staff_qs.filter(university_id__in=univ_ids)
        depts_qs = depts_qs.filter(university_id__in=univ_ids)
        classes_qs = classes_qs.filter(course__department__university_id__in=univ_ids)
        sessions_qs = sessions_qs.filter(class_section__course__department__university_id__in=univ_ids)
        records_qs = records_qs.filter(attendance_session__class_section__course__department__university_id__in=univ_ids)
        leaves_qs = leaves_qs.filter(staff__university_id__in=univ_ids)
        subs_qs = subs_qs.filter(requesting_staff__university_id__in=univ_ids)
        imports_qs = imports_qs.filter(university_id__in=univ_ids)

    if dept_ids is not None:
        students_qs = students_qs.filter(department_id__in=dept_ids)
        staff_qs = staff_qs.filter(department_id__in=dept_ids)
        depts_qs = depts_qs.filter(id__in=dept_ids)
        classes_qs = classes_qs.filter(course__department_id__in=dept_ids)
        sessions_qs = sessions_qs.filter(class_section__course__department_id__in=dept_ids)
        records_qs = records_qs.filter(attendance_session__class_section__course__department_id__in=dept_ids)
        leaves_qs = leaves_qs.filter(staff__department_id__in=dept_ids)
        subs_qs = subs_qs.filter(
            timetable_session__timetable_version__class_section__course__department_id__in=dept_ids
        )
        imports_qs = imports_qs.filter(department_id__in=dept_ids)

    att_counts = dict(
        records_qs.exclude(attendance_session__status=AttendanceSessionStatus.CANCELLED)
        .values_list("status")
        .annotate(cnt=Count("id"))
    )

    recent_audit = []
    if roles & {RoleChoices.SUPER_ADMIN, RoleChoices.UNIVERSITY_ADMIN}:
        recent_audit = [
            {
                "id": str(a.id),
                "action": a.action,
                "entity_type": a.entity_type,
                "actor": a.actor.username if a.actor else "system",
                "created_at": a.created_at.isoformat(),
            }
            for a in AuditLog.objects.select_related("actor")[:8]
        ]

    recent_imports = [
        {
            "id": str(j.id),
            "filename": j.original_filename,
            "status": j.status,
            "inserted_rows": j.inserted_rows,
            "created_at": j.created_at.isoformat(),
        }
        for j in imports_qs[:5]
    ]

    return {
        "role_view": "ADMIN",
        "date": str(today),
        "total_students": students_qs.count(),
        "total_staff": staff_qs.count(),
        "total_departments": depts_qs.count(),
        "active_classes": classes_qs.count(),
        "todays_scheduled_sessions": sessions_qs.count(),
        "attendance_summary": {
            "PRESENT": att_counts.get(AttendanceStatus.PRESENT, 0),
            "ABSENT": att_counts.get(AttendanceStatus.ABSENT, 0),
            "OD": att_counts.get(AttendanceStatus.OD, 0),
            "EXEMPTED": att_counts.get(AttendanceStatus.EXEMPTED, 0),
            "PENDING": att_counts.get(AttendanceStatus.PENDING, 0),
        },
        "pending_leave_requests": leaves_qs.count(),
        "pending_substitute_requests": subs_qs.count(),
        "recent_imports": recent_imports,
        "recent_audit_activity": recent_audit,
    }


REPORT_TYPES = {
    "student_attendance",
    "class_attendance",
    "subject_attendance",
    "staff_attendance",
    "daily_attendance",
    "monthly_attendance",
    "semester_attendance",
    "attendance_eligibility",
    "attendance_internal_marks",
    "test_wise_marks",
    "best_of_two",
    "final_internal_assessment",
    "leaves_substitutes",
    "import_history",
}


def _validate_scope_filters(*, user, filters: dict) -> tuple[set | None, set | None, bool]:
    """
    Validates query filter parameters against caller's role & object-level scope.
    Returns (univ_ids, dept_ids, is_staff_only).
    """
    roles = get_user_roles(user)
    univ_ids = get_scoped_university_ids(user)
    dept_ids = get_scoped_department_ids(user)
    is_staff_only = roles == {RoleChoices.TEACHING_STAFF}

    req_dept = filters.get("department")
    if req_dept:
        if is_staff_only:
            staff = StaffProfile.objects.filter(user=user).first()
            if not staff or str(staff.department_id) != str(req_dept):
                raise PermissionDenied("Cannot view reports for another department.")
        elif dept_ids is not None and str(req_dept) not in {str(d) for d in dept_ids}:
            raise PermissionDenied("Cannot view reports for another department.")

    req_class = filters.get("class_section")
    if req_class:
        cls = ClassSection.objects.select_related("course__department").filter(id=req_class).first()
        if cls:
            if univ_ids is not None and cls.course.department.university_id not in univ_ids:
                raise PermissionDenied("Cannot view reports outside your university.")
            if dept_ids is not None and cls.course.department_id not in dept_ids:
                raise PermissionDenied("Cannot view reports for another department's class.")
            if is_staff_only:
                if not StaffSubjectAssignment.objects.filter(
                    staff__user=user, class_section=cls, is_active=True
                ).exists():
                    raise PermissionDenied("You are not assigned to this class section.")

    return univ_ids, dept_ids, is_staff_only


def _scoped_enrollments(user, filters: dict, univ_ids, dept_ids, is_staff_only):
    qs = StudentEnrollment.objects.select_related(
        "student", "academic_year", "semester", "course__department", "class_section"
    ).filter(status=EnrollmentStatus.ACTIVE)

    if univ_ids is not None:
        qs = qs.filter(student__university_id__in=univ_ids)
    if dept_ids is not None:
        qs = qs.filter(student__department_id__in=dept_ids)
    if is_staff_only:
        assigned_classes = StaffSubjectAssignment.objects.filter(
            staff__user=user, is_active=True
        ).values_list("class_section_id", flat=True)
        qs = qs.filter(class_section_id__in=assigned_classes)

    if filters.get("academic_year"):
        qs = qs.filter(academic_year_id=filters["academic_year"])
    if filters.get("semester"):
        qs = qs.filter(semester_id=filters["semester"])
    if filters.get("department"):
        qs = qs.filter(student__department_id=filters["department"])
    if filters.get("class_section"):
        qs = qs.filter(class_section_id=filters["class_section"])
    if filters.get("student"):
        qs = qs.filter(student_id=filters["student"])
    return qs


def _scoped_attendance_sessions(user, filters: dict, univ_ids, dept_ids, is_staff_only):
    qs = AttendanceSession.objects.select_related(
        "class_section__course__department", "subject", "scheduled_staff__user"
    ).all()
    if univ_ids is not None:
        qs = qs.filter(class_section__course__department__university_id__in=univ_ids)
    if dept_ids is not None:
        qs = qs.filter(class_section__course__department_id__in=dept_ids)
    if is_staff_only:
        assigned_pairs = StaffSubjectAssignment.objects.filter(
            staff__user=user,
            class_section_id=OuterRef("class_section_id"),
            subject_id=OuterRef("subject_id"),
            is_active=True,
        )
        qs = qs.filter(Q(scheduled_staff__user=user) | Exists(assigned_pairs))

    if filters.get("academic_year"):
        qs = qs.filter(class_section__semester__academic_year_id=filters["academic_year"])
    if filters.get("semester"):
        qs = qs.filter(class_section__semester_id=filters["semester"])
    if filters.get("department"):
        qs = qs.filter(class_section__course__department_id=filters["department"])
    if filters.get("class_section"):
        qs = qs.filter(class_section_id=filters["class_section"])
    if filters.get("subject"):
        qs = qs.filter(subject_id=filters["subject"])
    if filters.get("staff"):
        qs = qs.filter(scheduled_staff_id=filters["staff"])
    if filters.get("start_date"):
        qs = qs.filter(academic_date__gte=filters["start_date"])
    if filters.get("end_date"):
        qs = qs.filter(academic_date__lte=filters["end_date"])
    return qs


def generate_report(*, report_type: str, user, filters: dict[str, Any]) -> dict[str, Any]:
    if report_type not in REPORT_TYPES:
        raise ValidationError({"report_type": f"Unsupported report type '{report_type}'."})

    univ_ids, dept_ids, is_staff_only = _validate_scope_filters(user=user, filters=filters)

    if report_type == "import_history":
        if is_staff_only:
            raise PermissionDenied("Teaching staff cannot access Excel import history reports.")
        jobs = ExcelImportJob.objects.select_related("uploaded_by", "department", "class_section").all()
        if univ_ids is not None:
            jobs = jobs.filter(university_id__in=univ_ids)
        if dept_ids is not None:
            jobs = jobs.filter(department_id__in=dept_ids)
        if filters.get("department"):
            jobs = jobs.filter(department_id=filters["department"])
        rows = [
            {
                "filename": j.original_filename,
                "department": j.department.code,
                "class": j.class_section.name,
                "status": j.status,
                "total": j.total_rows,
                "inserted": j.inserted_rows,
                "skipped": j.skipped_rows,
                "duplicates": j.duplicate_rows,
                "failed": j.failed_rows,
                "uploader": j.uploaded_by.full_name,
                "created_at": j.created_at.strftime("%Y-%m-%d %H:%M"),
            }
            for j in jobs[:200]
        ]
        return {
            "report_type": report_type,
            "title": "Excel Import History Report",
            "columns": ["filename", "department", "class", "status", "total", "inserted", "skipped", "duplicates", "failed", "uploader", "created_at"],
            "rows": rows,
        }

    if report_type == "leaves_substitutes":
        leaves = LeaveRequest.objects.select_related("staff__user", "staff__department").all()
        subs = SubstituteRequest.objects.select_related(
            "requesting_staff__user", "proposed_substitute__user", "timetable_session__subject"
        ).all()
        if is_staff_only:
            leaves = leaves.filter(staff__user=user)
            subs = subs.filter(Q(requesting_staff__user=user) | Q(proposed_substitute__user=user))
        else:
            if univ_ids is not None:
                leaves = leaves.filter(staff__university_id__in=univ_ids)
                subs = subs.filter(requesting_staff__university_id__in=univ_ids)
            if dept_ids is not None:
                leaves = leaves.filter(staff__department_id__in=dept_ids)
                subs = subs.filter(requesting_staff__department_id__in=dept_ids)

        rows = [
            {
                "kind": "LEAVE",
                "staff": leave_obj.staff.user.full_name,
                "date_range": f"{leave_obj.start_date} to {leave_obj.end_date}",
                "detail": leave_obj.leave_type,
                "status": leave_obj.status,
                "reason": leave_obj.reason,
            }
            for leave_obj in leaves[:100]
        ] + [
            {
                "kind": "SUBSTITUTE",
                "staff": f"{s.requesting_staff.user.full_name} -> {s.proposed_substitute.user.full_name}",
                "date_range": str(s.academic_date),
                "detail": f"P{s.timetable_session.period_number} {s.timetable_session.subject.code if s.timetable_session.subject else ''}",
                "status": s.status,
                "reason": s.reason,
            }
            for s in subs[:100]
        ]
        return {
            "report_type": report_type,
            "title": "Leave & Substitute Report",
            "columns": ["kind", "staff", "date_range", "detail", "status", "reason"],
            "rows": rows,
        }

    if report_type in ("test_wise_marks", "best_of_two", "final_internal_assessment"):
        cycles = (
            InternalAssessmentCycle.objects.select_related(
                "class_section__course__department", "subject", "rule_version"
            )
            .prefetch_related("tests__marks")
            .all()
        )
        if univ_ids is not None:
            cycles = cycles.filter(class_section__course__department__university_id__in=univ_ids)
        if dept_ids is not None:
            cycles = cycles.filter(class_section__course__department_id__in=dept_ids)
        if is_staff_only:
            assigned_pairs = StaffSubjectAssignment.objects.filter(
                staff__user=user,
                class_section_id=OuterRef("class_section_id"),
                subject_id=OuterRef("subject_id"),
                is_active=True,
            )
            cycles = cycles.filter(Exists(assigned_pairs))
        if filters.get("class_section"):
            cycles = cycles.filter(class_section_id=filters["class_section"])
        if filters.get("subject"):
            cycles = cycles.filter(subject_id=filters["subject"])
        if filters.get("semester"):
            cycles = cycles.filter(semester_id=filters["semester"])

        rows = []
        for c in cycles[:20]:
            preview = compute_best_of_two_preview(cycle=c)
            for r in preview["rows"]:
                rows.append(
                    {
                        "class": f"{c.class_section.course.code} {c.class_section.name}",
                        "subject": c.subject.code,
                        "cycle_status": c.status,
                        "registration_number": r["registration_number"],
                        "student_name": r["full_name"],
                        "test1": f"{r['test1_obtained']}/{r['test1_max']} ({r['test1_percentage']}%)" if r["test1_obtained"] else r["test1_status"],
                        "test2": f"{r['test2_obtained']}/{r['test2_max']} ({r['test2_percentage']}%)" if r["test2_obtained"] else r["test2_status"],
                        "best_of_two_pct": r["best_of_two_percentage"] or "N/A",
                        "assessment_internal": r["assessment_internal_marks"],
                        "attendance_internal": r["attendance_internal_marks"],
                        "total_internal": r["total_internal_marks"],
                    }
                )
        return {
            "report_type": report_type,
            "title": "Internal Assessment & Best-of-Two Report",
            "columns": [
                "class", "subject", "cycle_status", "registration_number", "student_name",
                "test1", "test2", "best_of_two_pct", "assessment_internal", "attendance_internal", "total_internal"
            ],
            "rows": rows,
        }

    if report_type in ("daily_attendance", "monthly_attendance", "staff_attendance"):
        sessions = _scoped_attendance_sessions(user, filters, univ_ids, dept_ids, is_staff_only).exclude(
            status=AttendanceSessionStatus.CANCELLED
        )
        grouped = defaultdict(lambda: {"sessions": 0, "present": 0, "absent": 0, "od": 0, "pending": 0})
        for sess in sessions.prefetch_related("records"):
            if report_type == "daily_attendance":
                key = str(sess.academic_date)
            elif report_type == "monthly_attendance":
                key = sess.academic_date.strftime("%Y-%m")
            else:
                key = f"{sess.scheduled_staff.employee_code} - {sess.scheduled_staff.user.full_name}"
            grouped[key]["sessions"] += 1
            for rec in sess.records.all():
                if rec.status == AttendanceStatus.PRESENT:
                    grouped[key]["present"] += 1
                elif rec.status == AttendanceStatus.ABSENT:
                    grouped[key]["absent"] += 1
                elif rec.status == AttendanceStatus.OD:
                    grouped[key]["od"] += 1
                elif rec.status == AttendanceStatus.PENDING:
                    grouped[key]["pending"] += 1

        rows = [
            {"group": k, **v}
            for k, v in sorted(grouped.items())
        ]
        return {
            "report_type": report_type,
            "title": f"{report_type.replace('_', ' ').title()} Report",
            "columns": ["group", "sessions", "present", "absent", "od", "pending"],
            "rows": rows,
        }

    # Student / Class / Subject / Semester / Eligibility / Attendance Internal Marks reports
    enrollments = list(
        _scoped_enrollments(user, filters, univ_ids, dept_ids, is_staff_only)
        .select_related("class_section__course__department", "class_section__semester__academic_year")[:200]
    )
    subject_obj = Subject.objects.filter(id=filters["subject"]).first() if filters.get("subject") else None
    start_d = date.fromisoformat(filters["start_date"]) if filters.get("start_date") else None
    end_d = date.fromisoformat(filters["end_date"]) if filters.get("end_date") else None

    enrollments_by_class = defaultdict(list)
    for enr in enrollments:
        enrollments_by_class[enr.class_section_id].append(enr)

    metrics_by_enr = {}
    for cls_enrs in enrollments_by_class.values():
        cls_obj = cls_enrs[0].class_section
        rv = resolve_rule_version(class_section=cls_obj, subject=subject_obj)
        metrics_by_enr.update(
            calculate_bulk_attendance_metrics(
                student_enrollments=cls_enrs,
                class_section=cls_obj,
                subject=subject_obj,
                rule_version=rv,
                start_date=start_d,
                end_date=end_d,
            )
        )

    rows = []
    for enr in enrollments:
        m = metrics_by_enr[enr.id]
        rows.append(
            {
                "registration_number": enr.student.registration_number,
                "student_name": enr.student.full_name,
                "class": f"{enr.course.code} {enr.class_section.name}",
                "attended": m["eligible_attended"],
                "conducted": m["eligible_conducted"],
                "pending": m["counts"]["pending"],
                "cancelled_excluded": m["counts"]["cancelled_excluded"],
                "holiday_excluded": m["counts"]["holiday_excluded"],
                "attendance_percentage": m["attendance_percentage"] or "N/A",
                "eligible": "Eligible" if m["is_eligible"] is True else ("Shortage" if m["is_eligible"] is False else "N/A"),
                "attendance_internal_marks": m["attendance_internal_marks"],
            }
        )

    return {
        "report_type": report_type,
        "title": f"{report_type.replace('_', ' ').title()} Report",
        "columns": [
            "registration_number", "student_name", "class", "attended", "conducted",
            "pending", "cancelled_excluded", "holiday_excluded",
            "attendance_percentage", "eligible", "attendance_internal_marks"
        ],
        "rows": rows,
    }
