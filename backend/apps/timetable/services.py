from django.db import transaction
from django.db.models import Max
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.academics.models import ClassSection
from apps.audit.models import AuditAction
from apps.audit.services import record_audit_log
from apps.subjects.models import StaffSubjectAssignment
from apps.timetable.models import TimetableSession, TimetableStatus, TimetableVersion
from common.timezone import get_university_today


def validate_timetable_session_conflicts(
    *,
    version: TimetableVersion,
    day_of_week: int,
    period_number: int,
    start_time,
    end_time,
    subject,
    staff,
    room_code: str,
    is_break: bool,
    exclude_session_id=None,
) -> None:
    if end_time <= start_time:
        raise ValidationError({"end_time": "End time must be after start time."})

    if is_break:
        return

    if not subject or not staff:
        raise ValidationError("Non-break timetable sessions require both subject and staff.")

    if subject.course_id != version.class_section.course_id or subject.semester_id != version.class_section.semester_id:
        raise ValidationError({"subject": "Subject does not belong to this class section's course and semester."})

    if not StaffSubjectAssignment.objects.filter(
        staff=staff,
        class_section=version.class_section,
        subject=subject,
        is_active=True,
    ).exists():
        raise ValidationError(
            {"staff": f"Staff {staff.employee_code} is not assigned to teach {subject.code} for this class."}
        )

    semester = version.class_section.semester

    # 1. Check staff schedule conflicts in PUBLISHED timetables (other classes in same semester) + same draft
    staff_published_conflicts = TimetableSession.objects.filter(
        timetable_version__status=TimetableStatus.PUBLISHED,
        timetable_version__class_section__semester=semester,
        timetable_version__is_saturday_custom=version.is_saturday_custom,
        day_of_week=day_of_week,
        staff=staff,
        is_break=False,
        start_time__lt=end_time,
        end_time__gt=start_time,
    ).exclude(timetable_version__class_section=version.class_section)

    if staff_published_conflicts.exists():
        conflict = staff_published_conflicts.select_related("timetable_version__class_section").first()
        raise ValidationError(
            {
                "staff": (
                    f"Staff conflict: {staff.user.full_name} is already scheduled in "
                    f"{conflict.timetable_version.class_section} on day {day_of_week} "
                    f"({conflict.start_time}-{conflict.end_time})."
                )
            }
        )

    staff_draft_conflicts = TimetableSession.objects.filter(
        timetable_version=version,
        day_of_week=day_of_week,
        staff=staff,
        is_break=False,
        start_time__lt=end_time,
        end_time__gt=start_time,
    )
    if exclude_session_id:
        staff_draft_conflicts = staff_draft_conflicts.exclude(id=exclude_session_id)
    if staff_draft_conflicts.exists():
        raise ValidationError({"staff": "Staff member already has an overlapping session in this timetable draft."})

    # 2. Check room schedule conflicts when room_code is configured
    clean_room = (room_code or "").strip().upper()
    if clean_room:
        room_published_conflicts = TimetableSession.objects.filter(
            timetable_version__status=TimetableStatus.PUBLISHED,
            timetable_version__class_section__semester=semester,
            timetable_version__is_saturday_custom=version.is_saturday_custom,
            day_of_week=day_of_week,
            room_code__iexact=clean_room,
            is_break=False,
            start_time__lt=end_time,
            end_time__gt=start_time,
        ).exclude(timetable_version__class_section=version.class_section)

        if room_published_conflicts.exists():
            conflict = room_published_conflicts.select_related("timetable_version__class_section").first()
            raise ValidationError(
                {
                    "room_code": (
                        f"Classroom conflict: Room {clean_room} is already booked by "
                        f"{conflict.timetable_version.class_section} on day {day_of_week} "
                        f"({conflict.start_time}-{conflict.end_time})."
                    )
                }
            )


@transaction.atomic
def create_timetable_version(
    *, class_section: ClassSection, is_saturday_custom: bool = False, notes: str = ""
) -> TimetableVersion:
    max_v = (
        TimetableVersion.objects.filter(class_section=class_section).aggregate(m=Max("version_number"))["m"]
        or 0
    )
    return TimetableVersion.objects.create(
        class_section=class_section,
        version_number=max_v + 1,
        status=TimetableStatus.DRAFT,
        is_saturday_custom=is_saturday_custom,
        notes=notes,
    )


@transaction.atomic
def clone_version_to_draft(*, source_version: TimetableVersion) -> TimetableVersion:
    new_version = create_timetable_version(
        class_section=source_version.class_section,
        is_saturday_custom=source_version.is_saturday_custom,
        notes=f"Cloned from v{source_version.version_number}",
    )
    sessions_to_create = [
        TimetableSession(
            timetable_version=new_version,
            day_of_week=s.day_of_week,
            period_number=s.period_number,
            start_time=s.start_time,
            end_time=s.end_time,
            subject=s.subject,
            staff=s.staff,
            room_code=s.room_code,
            is_break=s.is_break,
        )
        for s in source_version.sessions.all()
    ]
    TimetableSession.objects.bulk_create(sessions_to_create)
    return new_version


@transaction.atomic
def publish_timetable_version(*, version: TimetableVersion, actor, effective_from=None, request=None) -> TimetableVersion:
    locked_version = TimetableVersion.objects.select_for_update().get(id=version.id)
    if locked_version.status != TimetableStatus.DRAFT:
        raise ValidationError("Only DRAFT timetable versions can be published.")

    sessions = list(locked_version.sessions.select_related("subject", "staff__user").all())
    if not sessions:
        raise ValidationError("Cannot publish an empty timetable version.")

    for s in sessions:
        validate_timetable_session_conflicts(
            version=locked_version,
            day_of_week=s.day_of_week,
            period_number=s.period_number,
            start_time=s.start_time,
            end_time=s.end_time,
            subject=s.subject,
            staff=s.staff,
            room_code=s.room_code,
            is_break=s.is_break,
            exclude_session_id=s.id,
        )

    eff_date = effective_from or get_university_today()

    # Archive previous published version of the same type (regular vs custom Saturday)
    TimetableVersion.objects.filter(
        class_section=locked_version.class_section,
        is_saturday_custom=locked_version.is_saturday_custom,
        status=TimetableStatus.PUBLISHED,
    ).update(status=TimetableStatus.ARCHIVED, effective_to=eff_date)

    locked_version.status = TimetableStatus.PUBLISHED
    locked_version.effective_from = eff_date
    locked_version.published_by = actor
    locked_version.published_at = timezone.now()
    locked_version.save(
        update_fields=["status", "effective_from", "published_by", "published_at", "updated_at"]
    )

    record_audit_log(
        actor=actor,
        action=AuditAction.UPDATE,
        entity_type="TimetableVersion",
        entity_id=locked_version.id,
        after_state={
            "status": TimetableStatus.PUBLISHED,
            "class_section_id": str(locked_version.class_section_id),
            "version_number": locked_version.version_number,
        },
        request=request,
    )
    return locked_version
