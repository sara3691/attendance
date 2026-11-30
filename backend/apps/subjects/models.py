from decimal import Decimal

from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models
from django.db.models import Q

from apps.academics.models import AcademicYear, ClassSection, Course, Semester
from apps.departments.models import Department
from apps.staff.models import StaffProfile
from common.models import SoftDeleteModel


class SubjectType(models.TextChoices):
    THEORY = "THEORY", "Theory"
    PRACTICAL = "PRACTICAL", "Practical"
    CONFIGURABLE = "CONFIGURABLE", "Configurable"


class Subject(SoftDeleteModel):
    department = models.ForeignKey(Department, on_delete=models.PROTECT, related_name="subjects")
    course = models.ForeignKey(Course, on_delete=models.PROTECT, related_name="subjects")
    academic_year = models.ForeignKey(AcademicYear, on_delete=models.PROTECT, related_name="subjects")
    semester = models.ForeignKey(Semester, on_delete=models.PROTECT, related_name="subjects")
    code = models.CharField(max_length=32)
    name = models.CharField(max_length=150)
    subject_type = models.CharField(
        max_length=20, choices=SubjectType.choices, default=SubjectType.THEORY
    )
    max_internal_marks = models.DecimalField(
        max_digits=6,
        decimal_places=2,
        default=Decimal("25.00"),
        validators=[MinValueValidator(Decimal("0.00"))],
    )
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "subjects_subject"
        ordering = ["code"]
        constraints = [
            models.UniqueConstraint(
                fields=["course", "semester", "code"],
                condition=Q(is_deleted=False),
                name="uq_subject_course_sem_code",
            )
        ]

    def __str__(self) -> str:
        return f"{self.code} - {self.name}"


class StaffSubjectAssignment(SoftDeleteModel):
    staff = models.ForeignKey(
        StaffProfile, on_delete=models.PROTECT, related_name="subject_assignments"
    )
    class_section = models.ForeignKey(
        ClassSection, on_delete=models.PROTECT, related_name="staff_assignments"
    )
    subject = models.ForeignKey(
        Subject, on_delete=models.PROTECT, related_name="staff_assignments"
    )
    is_primary = models.BooleanField(default=True)
    is_active = models.BooleanField(default=True)
    assigned_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
    )

    class Meta:
        db_table = "subjects_staff_assignment"
        ordering = ["class_section__course__code", "subject__code"]
        constraints = [
            models.UniqueConstraint(
                fields=["staff", "class_section", "subject"],
                condition=Q(is_deleted=False, is_active=True),
                name="uq_active_staff_class_subject",
            )
        ]

    def __str__(self) -> str:
        return f"{self.staff.employee_code} -> {self.class_section} ({self.subject.code})"
