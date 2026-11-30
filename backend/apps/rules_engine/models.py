from django.conf import settings
from django.db import models
from django.db.models import Q

from apps.academics.models import AcademicYear, ClassSection, Course, Semester
from apps.subjects.models import Subject
from apps.university.models import University
from common.models import TimeStampedModel


class RuleType(models.TextChoices):
    ATTENDANCE = "ATTENDANCE", "Attendance Rule"
    INTERNAL_ASSESSMENT = "INTERNAL_ASSESSMENT", "Internal Assessment Rule"
    COMBINED = "COMBINED", "Combined Academic Policy"


def default_rule_config() -> dict:
    return {
        # Attendance configuration
        "min_required_percentage": "75.00",
        "periods_per_day": 6,
        "period_duration_minutes": 50,
        "od_counts_as_present": True,
        "exempted_treatment": "EXCLUDE_FROM_DENOMINATOR",  # EXCLUDE_FROM_DENOMINATOR | COUNT_AS_PRESENT | INCLUDE_IN_DENOMINATOR
        "attendance_internal_max": "5.00",
        # Best-of-two internal assessment configuration
        "test1_name": "Internal Test 1",
        "test1_max_marks": "50.00",
        "test2_name": "Internal Test 2",
        "test2_max_marks": "50.00",
        "assessment_internal_max": "5.00",
        "absent_policy": "TREAT_AS_ZERO",  # TREAT_AS_ZERO | EXCLUDE_TEST
        "exempted_policy": "USE_OTHER_VALID_TEST",  # USE_OTHER_VALID_TEST | EXCLUDE_FROM_ASSESSMENT
        # Rounding
        "rounding_mode": "HALF_UP",  # HALF_UP | CEILING | FLOOR | NONE
        "rounding_precision": 2,
    }


class AcademicRule(TimeStampedModel):
    university = models.ForeignKey(University, on_delete=models.PROTECT, related_name="academic_rules")
    name = models.CharField(max_length=150)
    rule_type = models.CharField(max_length=32, choices=RuleType.choices, default=RuleType.COMBINED)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "rules_engine_rule"
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(fields=["university", "name"], name="uq_academic_rule_univ_name")
        ]

    def __str__(self) -> str:
        return f"{self.name} ({self.university.code})"


class RuleVersion(TimeStampedModel):
    academic_rule = models.ForeignKey(
        AcademicRule, on_delete=models.PROTECT, related_name="versions"
    )
    version_number = models.PositiveIntegerField()
    effective_from = models.DateField()
    config = models.JSONField(default=default_rule_config)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
    )

    class Meta:
        db_table = "rules_engine_version"
        ordering = ["-version_number"]
        constraints = [
            models.UniqueConstraint(
                fields=["academic_rule", "version_number"],
                name="uq_rule_version_number",
            )
        ]

    def __str__(self) -> str:
        return f"{self.academic_rule.name} v{self.version_number}"


class RuleAssignment(TimeStampedModel):
    rule_version = models.ForeignKey(
        RuleVersion, on_delete=models.PROTECT, related_name="assignments"
    )
    academic_year = models.ForeignKey(
        AcademicYear, on_delete=models.PROTECT, related_name="rule_assignments"
    )
    semester = models.ForeignKey(
        Semester, on_delete=models.PROTECT, related_name="rule_assignments"
    )
    course = models.ForeignKey(
        Course, null=True, blank=True, on_delete=models.PROTECT, related_name="rule_assignments"
    )
    class_section = models.ForeignKey(
        ClassSection, null=True, blank=True, on_delete=models.PROTECT, related_name="rule_assignments"
    )
    subject = models.ForeignKey(
        Subject, null=True, blank=True, on_delete=models.PROTECT, related_name="rule_assignments"
    )
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "rules_engine_assignment"
        constraints = [
            models.UniqueConstraint(
                fields=["academic_year", "semester", "course", "class_section", "subject"],
                condition=Q(is_active=True),
                name="uq_active_rule_assignment_scope",
            )
        ]
