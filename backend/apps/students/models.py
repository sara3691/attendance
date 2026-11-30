from django.conf import settings
from django.db import models
from django.db.models import Q

from apps.academics.models import AcademicYear, ClassSection, Course, Semester
from apps.departments.models import Department
from apps.university.models import University
from common.models import SoftDeleteModel


class Student(SoftDeleteModel):
    """Master student identity record (never duplicated across semesters)."""

    university = models.ForeignKey(University, on_delete=models.PROTECT, related_name="students")
    department = models.ForeignKey(Department, on_delete=models.PROTECT, related_name="students")
    registration_number = models.CharField(max_length=64, db_index=True)
    full_name = models.CharField(max_length=150)
    date_of_birth = models.DateField(null=True, blank=True)
    email = models.EmailField(blank=True, default="")
    phone = models.CharField(max_length=32, blank=True, default="")
    guardian_name = models.CharField(max_length=150, blank=True, default="")
    metadata = models.JSONField(default=dict, blank=True)
    is_active = models.BooleanField(default=True)
    # Ready for future v2 student portal login
    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="student_profile",
    )

    class Meta:
        db_table = "students_student"
        ordering = ["registration_number"]
        constraints = [
            models.UniqueConstraint(
                fields=["university", "registration_number"],
                condition=Q(is_deleted=False),
                name="uq_student_univ_reg_number",
            )
        ]

    def __str__(self) -> str:
        return f"{self.registration_number} - {self.full_name}"


class EnrollmentStatus(models.TextChoices):
    ACTIVE = "ACTIVE", "Active"
    PROMOTED = "PROMOTED", "Promoted"
    DETAINED = "DETAINED", "Detained"
    DROPPED = "DROPPED", "Dropped"
    COMPLETED = "COMPLETED", "Completed"


class StudentEnrollment(SoftDeleteModel):
    """Semester-specific enrollment linking a master Student to a ClassSection."""

    student = models.ForeignKey(Student, on_delete=models.PROTECT, related_name="enrollments")
    academic_year = models.ForeignKey(AcademicYear, on_delete=models.PROTECT, related_name="enrollments")
    semester = models.ForeignKey(Semester, on_delete=models.PROTECT, related_name="enrollments")
    course = models.ForeignKey(Course, on_delete=models.PROTECT, related_name="enrollments")
    class_section = models.ForeignKey(ClassSection, on_delete=models.PROTECT, related_name="enrollments")
    roll_number = models.CharField(max_length=32, blank=True, default="")
    status = models.CharField(
        max_length=20, choices=EnrollmentStatus.choices, default=EnrollmentStatus.ACTIVE, db_index=True
    )
    enrolled_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "students_enrollment"
        ordering = ["roll_number", "student__registration_number"]
        constraints = [
            models.UniqueConstraint(
                fields=["student", "academic_year", "semester"],
                condition=Q(is_deleted=False),
                name="uq_student_year_semester_enrollment",
            )
        ]

    def __str__(self) -> str:
        return f"{self.student.registration_number} -> {self.class_section}"
