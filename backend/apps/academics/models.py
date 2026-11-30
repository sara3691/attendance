from django.core.validators import MinValueValidator
from django.db import models
from django.db.models import Q

from apps.departments.models import Department
from apps.university.models import University
from common.models import SoftDeleteModel


class Course(SoftDeleteModel):
    department = models.ForeignKey(Department, on_delete=models.PROTECT, related_name="courses")
    name = models.CharField(max_length=150)
    code = models.CharField(max_length=32)
    duration_years = models.PositiveSmallIntegerField(default=3, validators=[MinValueValidator(1)])
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "academics_course"
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(
                fields=["department", "code"],
                condition=Q(is_deleted=False),
                name="uq_course_dept_active_code",
            )
        ]

    def __str__(self) -> str:
        return f"{self.code} - {self.name}"


class AcademicYear(SoftDeleteModel):
    university = models.ForeignKey(University, on_delete=models.PROTECT, related_name="academic_years")
    name = models.CharField(max_length=64)
    start_date = models.DateField()
    end_date = models.DateField()
    is_current = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "academics_academic_year"
        ordering = ["-start_date"]
        constraints = [
            models.UniqueConstraint(
                fields=["university", "name"],
                condition=Q(is_deleted=False),
                name="uq_academic_year_univ_name",
            ),
            models.UniqueConstraint(
                fields=["university"],
                condition=Q(is_current=True, is_deleted=False),
                name="uq_academic_year_single_current",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.name} ({self.university.code})"


class Semester(SoftDeleteModel):
    academic_year = models.ForeignKey(AcademicYear, on_delete=models.PROTECT, related_name="semesters")
    name = models.CharField(max_length=64)
    number = models.PositiveSmallIntegerField(validators=[MinValueValidator(1)])
    start_date = models.DateField()
    end_date = models.DateField()
    is_current = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "academics_semester"
        ordering = ["academic_year__start_date", "number"]
        constraints = [
            models.UniqueConstraint(
                fields=["academic_year", "number"],
                condition=Q(is_deleted=False),
                name="uq_semester_year_number",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.academic_year.name} - {self.name}"


class ClassSection(SoftDeleteModel):
    course = models.ForeignKey(Course, on_delete=models.PROTECT, related_name="class_sections")
    semester = models.ForeignKey(Semester, on_delete=models.PROTECT, related_name="class_sections")
    name = models.CharField(max_length=64)
    room_code = models.CharField(max_length=32, blank=True, default="")
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "academics_class_section"
        ordering = ["course__code", "name"]
        constraints = [
            models.UniqueConstraint(
                fields=["course", "semester", "name"],
                condition=Q(is_deleted=False),
                name="uq_class_course_sem_name",
            )
        ]

    def __str__(self) -> str:
        return f"{self.course.code} - {self.name} ({self.semester.name})"
