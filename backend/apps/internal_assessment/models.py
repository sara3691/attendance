from decimal import Decimal

from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models

from apps.academics.models import AcademicYear, ClassSection, Semester
from apps.rules_engine.models import RuleVersion
from apps.students.models import StudentEnrollment
from apps.subjects.models import Subject
from common.models import TimeStampedModel


class AssessmentCycleStatus(models.TextChoices):
    OPEN = "OPEN", "Open"
    FINALIZED = "FINALIZED", "Finalized"


class InternalAssessmentCycle(TimeStampedModel):
    academic_year = models.ForeignKey(
        AcademicYear, on_delete=models.PROTECT, related_name="assessment_cycles"
    )
    semester = models.ForeignKey(
        Semester, on_delete=models.PROTECT, related_name="assessment_cycles"
    )
    class_section = models.ForeignKey(
        ClassSection, on_delete=models.PROTECT, related_name="assessment_cycles"
    )
    subject = models.ForeignKey(
        Subject, on_delete=models.PROTECT, related_name="assessment_cycles"
    )
    rule_version = models.ForeignKey(
        RuleVersion, on_delete=models.PROTECT, related_name="assessment_cycles"
    )
    name = models.CharField(max_length=128)
    status = models.CharField(
        max_length=20,
        choices=AssessmentCycleStatus.choices,
        default=AssessmentCycleStatus.OPEN,
        db_index=True,
    )

    class Meta:
        db_table = "internal_assessment_cycle"
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["class_section", "subject", "name"],
                name="uq_assessment_cycle_class_subject_name",
            )
        ]

    def __str__(self) -> str:
        return f"{self.class_section} - {self.subject.code} ({self.name})"


class AssessmentTest(TimeStampedModel):
    cycle = models.ForeignKey(
        InternalAssessmentCycle, on_delete=models.CASCADE, related_name="tests"
    )
    test_number = models.PositiveSmallIntegerField(
        validators=[MinValueValidator(1), MaxValueValidator(2)]
    )
    name = models.CharField(max_length=100)
    max_marks = models.DecimalField(
        max_digits=7,
        decimal_places=2,
        validators=[MinValueValidator(Decimal("0.01"))],
    )
    conducted_date = models.DateField(null=True, blank=True)

    class Meta:
        db_table = "internal_assessment_test"
        ordering = ["test_number"]
        constraints = [
            models.UniqueConstraint(
                fields=["cycle", "test_number"],
                name="uq_assessment_test_cycle_number",
            )
        ]

    def __str__(self) -> str:
        return f"{self.cycle} - Test {self.test_number}: {self.name} (/{self.max_marks})"


class TestMarkStatus(models.TextChoices):
    __test__ = False
    SCORED = "SCORED", "Scored"
    ABSENT = "ABSENT", "Absent"
    EXEMPTED = "EXEMPTED", "Exempted"
    PENDING = "PENDING", "Pending"
    MISSING = "MISSING", "Missing"


class StudentTestMark(TimeStampedModel):
    assessment_test = models.ForeignKey(
        AssessmentTest, on_delete=models.CASCADE, related_name="marks"
    )
    student_enrollment = models.ForeignKey(
        StudentEnrollment, on_delete=models.PROTECT, related_name="test_marks"
    )
    obtained_marks = models.DecimalField(
        max_digits=7, decimal_places=2, null=True, blank=True
    )
    status = models.CharField(
        max_length=20,
        choices=TestMarkStatus.choices,
        default=TestMarkStatus.MISSING,
        db_index=True,
    )
    entered_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
    )

    class Meta:
        db_table = "internal_assessment_mark"
        ordering = ["student_enrollment__roll_number", "student_enrollment__student__registration_number"]
        constraints = [
            models.UniqueConstraint(
                fields=["assessment_test", "student_enrollment"],
                name="uq_test_mark_test_enrollment",
            )
        ]


class MarkCorrectionLog(models.Model):
    student_test_mark = models.ForeignKey(
        StudentTestMark, on_delete=models.CASCADE, related_name="correction_logs"
    )
    previous_status = models.CharField(max_length=20, choices=TestMarkStatus.choices)
    previous_marks = models.DecimalField(max_digits=7, decimal_places=2, null=True, blank=True)
    new_status = models.CharField(max_length=20, choices=TestMarkStatus.choices)
    new_marks = models.DecimalField(max_digits=7, decimal_places=2, null=True, blank=True)
    reason = models.TextField()
    corrected_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="mark_corrections"
    )
    corrected_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "internal_assessment_mark_correction_log"
        ordering = ["-corrected_at"]


class FinalizedResult(TimeStampedModel):
    cycle = models.ForeignKey(
        InternalAssessmentCycle, on_delete=models.PROTECT, related_name="finalized_results"
    )
    student_enrollment = models.ForeignKey(
        StudentEnrollment, on_delete=models.PROTECT, related_name="finalized_results"
    )
    rule_version = models.ForeignKey(
        RuleVersion, on_delete=models.PROTECT, related_name="finalized_results"
    )
    attendance_percentage = models.DecimalField(max_digits=6, decimal_places=2, null=True, blank=True)
    attendance_internal_marks = models.DecimalField(max_digits=6, decimal_places=2)
    test1_percentage = models.DecimalField(max_digits=6, decimal_places=2, null=True, blank=True)
    test2_percentage = models.DecimalField(max_digits=6, decimal_places=2, null=True, blank=True)
    best_of_two_percentage = models.DecimalField(max_digits=6, decimal_places=2, null=True, blank=True)
    selected_test_number = models.PositiveSmallIntegerField(null=True, blank=True)
    assessment_internal_marks = models.DecimalField(max_digits=6, decimal_places=2)
    total_internal_marks = models.DecimalField(max_digits=6, decimal_places=2)
    calculation_snapshot = models.JSONField(default=dict)
    finalized_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+"
    )
    finalized_at = models.DateTimeField()

    class Meta:
        db_table = "internal_assessment_finalized_result"
        constraints = [
            models.UniqueConstraint(
                fields=["cycle", "student_enrollment"],
                name="uq_finalized_result_cycle_enrollment",
            )
        ]
