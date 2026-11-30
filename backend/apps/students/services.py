from django.db import transaction
from rest_framework.exceptions import ValidationError

from apps.academics.models import ClassSection
from apps.audit.models import AuditAction
from apps.audit.services import record_audit_log
from apps.departments.models import Department
from apps.students.models import EnrollmentStatus, Student, StudentEnrollment


def validate_enrollment_hierarchy(*, department: Department, class_section: ClassSection) -> None:
    if class_section.course.department_id != department.id:
        raise ValidationError(
            {"class_section": "Selected class section does not belong to the specified department."}
        )


@transaction.atomic
def create_student_with_enrollment(
    *,
    department: Department,
    registration_number: str,
    full_name: str,
    class_section: ClassSection,
    date_of_birth=None,
    email: str = "",
    phone: str = "",
    guardian_name: str = "",
    roll_number: str = "",
    metadata: dict | None = None,
    actor=None,
    request=None,
) -> tuple[Student, StudentEnrollment]:
    validate_enrollment_hierarchy(department=department, class_section=class_section)
    reg_no = registration_number.strip().upper()
    if Student.objects.filter(university=department.university, registration_number=reg_no).exists():
        raise ValidationError(
            {"registration_number": f"Student with registration number '{reg_no}' already exists in this university."}
        )

    student = Student.objects.create(
        university=department.university,
        department=department,
        registration_number=reg_no,
        full_name=full_name.strip(),
        date_of_birth=date_of_birth,
        email=email.strip(),
        phone=phone.strip(),
        guardian_name=guardian_name.strip(),
        metadata=metadata or {},
    )
    enrollment = StudentEnrollment.objects.create(
        student=student,
        academic_year=class_section.semester.academic_year,
        semester=class_section.semester,
        course=class_section.course,
        class_section=class_section,
        roll_number=roll_number.strip(),
        status=EnrollmentStatus.ACTIVE,
    )
    record_audit_log(
        actor=actor,
        action=AuditAction.CREATE,
        entity_type="Student",
        entity_id=student.id,
        after_state={
            "registration_number": student.registration_number,
            "enrollment_id": str(enrollment.id),
            "class_section_id": str(class_section.id),
        },
        request=request,
    )
    return student, enrollment


@transaction.atomic
def promote_students(
    *,
    source_enrollment_ids: list,
    target_class_section: ClassSection,
    actor=None,
    request=None,
) -> list[StudentEnrollment]:
    """Promote students by marking prior enrollments PROMOTED and creating new enrollments for the same Student identities."""
    source_enrollments = list(
        StudentEnrollment.objects.select_for_update()
        .select_related("student", "semester", "academic_year", "course")
        .filter(id__in=source_enrollment_ids)
    )
    if len(source_enrollments) != len(set(source_enrollment_ids)):
        raise ValidationError("One or more source enrollments were not found.")

    target_semester = target_class_section.semester
    target_year = target_semester.academic_year
    target_course = target_class_section.course
    created: list[StudentEnrollment] = []

    for src in source_enrollments:
        if src.student.department_id != target_course.department_id:
            raise ValidationError(
                f"Student {src.student.registration_number} belongs to a different department than the target class."
            )
        if src.academic_year_id == target_year.id and src.semester_id == target_semester.id:
            raise ValidationError(
                f"Student {src.student.registration_number} is already enrolled in the target academic year and semester."
            )
        if StudentEnrollment.objects.filter(
            student=src.student, academic_year=target_year, semester=target_semester
        ).exists():
            raise ValidationError(
                f"Student {src.student.registration_number} already has an enrollment in {target_year.name} - {target_semester.name}."
            )

        src.status = EnrollmentStatus.PROMOTED
        src.save(update_fields=["status", "updated_at"])

        new_enrollment = StudentEnrollment.objects.create(
            student=src.student,
            academic_year=target_year,
            semester=target_semester,
            course=target_course,
            class_section=target_class_section,
            roll_number=src.roll_number,
            status=EnrollmentStatus.ACTIVE,
        )
        created.append(new_enrollment)

    record_audit_log(
        actor=actor,
        action=AuditAction.PROMOTE,
        entity_type="StudentEnrollment",
        entity_id=target_class_section.id,
        after_state={
            "promoted_count": len(created),
            "target_class_section_id": str(target_class_section.id),
        },
        request=request,
    )
    return created
