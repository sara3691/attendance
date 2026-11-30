from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.db.models import Q

from apps.academics.models import ClassSection
from apps.staff.models import StaffProfile
from apps.subjects.models import Subject
from apps.university.models import University
from common.models import SoftDeleteModel, TimeStampedModel


def default_regular_weekdays():
    return [0, 1, 2, 3, 4]


class TimetableConfiguration(TimeStampedModel):
    """University-level regular weekday configuration (default Mon-Fri: [0..4])."""

    university = models.OneToOneField(
        University, on_delete=models.CASCADE, related_name="timetable_config"
    )
    regular_weekdays = models.JSONField(default=default_regular_weekdays)

    class Meta:
        db_table = "timetable_config"

    def __str__(self) -> str:
        return f"TimetableConfig({self.university.code})"


class PeriodTemplate(SoftDeleteModel):
    university = models.ForeignKey(
        University, on_delete=models.PROTECT, related_name="period_templates"
    )
    name = models.CharField(max_length=64)
    period_number = models.PositiveSmallIntegerField(validators=[MinValueValidator(1)])
    start_time = models.TimeField()
    end_time = models.TimeField()
    is_break = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "timetable_period_template"
        ordering = ["period_number"]
        constraints = [
            models.UniqueConstraint(
                fields=["university", "period_number"],
                condition=Q(is_deleted=False),
                name="uq_period_template_univ_num",
            )
        ]

    def __str__(self) -> str:
        return f"P{self.period_number} ({self.start_time}-{self.end_time})"


class TimetableStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    PUBLISHED = "PUBLISHED", "Published"
    ARCHIVED = "ARCHIVED", "Archived"


class TimetableVersion(TimeStampedModel):
    class_section = models.ForeignKey(
        ClassSection, on_delete=models.PROTECT, related_name="timetable_versions"
    )
    version_number = models.PositiveIntegerField()
    status = models.CharField(
        max_length=20, choices=TimetableStatus.choices, default=TimetableStatus.DRAFT, db_index=True
    )
    is_saturday_custom = models.BooleanField(default=False)
    effective_from = models.DateField(null=True, blank=True)
    effective_to = models.DateField(null=True, blank=True)
    published_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
    )
    published_at = models.DateTimeField(null=True, blank=True)
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "timetable_version"
        ordering = ["-version_number"]
        constraints = [
            models.UniqueConstraint(
                fields=["class_section", "version_number"],
                name="uq_timetable_class_version",
            )
        ]

    def __str__(self) -> str:
        return f"{self.class_section} v{self.version_number} ({self.status})"


class TimetableSession(TimeStampedModel):
    timetable_version = models.ForeignKey(
        TimetableVersion, on_delete=models.CASCADE, related_name="sessions"
    )
    day_of_week = models.PositiveSmallIntegerField(
        validators=[MinValueValidator(0), MaxValueValidator(6)]
    )
    period_number = models.PositiveSmallIntegerField(validators=[MinValueValidator(1)])
    start_time = models.TimeField()
    end_time = models.TimeField()
    subject = models.ForeignKey(
        Subject, null=True, blank=True, on_delete=models.PROTECT, related_name="timetable_sessions"
    )
    staff = models.ForeignKey(
        StaffProfile, null=True, blank=True, on_delete=models.PROTECT, related_name="timetable_sessions"
    )
    room_code = models.CharField(max_length=32, blank=True, default="")
    is_break = models.BooleanField(default=False)

    class Meta:
        db_table = "timetable_session"
        ordering = ["day_of_week", "period_number"]
        constraints = [
            models.UniqueConstraint(
                fields=["timetable_version", "day_of_week", "period_number"],
                name="uq_timetable_version_day_period",
            )
        ]

    def __str__(self) -> str:
        return f"Day {self.day_of_week} P{self.period_number}"


class SaturdayOverrideMode(models.TextChoices):
    FOLLOW_WEEKDAY = "FOLLOW_WEEKDAY", "Follow Weekday Timetable"
    CUSTOM_VERSION = "CUSTOM_VERSION", "Custom Saturday Timetable"
    SPECIAL_WORKING_DAY = "SPECIAL_WORKING_DAY", "Special Working Day"
    NO_CLASSES = "NO_CLASSES", "No Classes"


class SaturdayOverride(TimeStampedModel):
    university = models.ForeignKey(
        University, on_delete=models.PROTECT, related_name="saturday_overrides"
    )
    academic_date = models.DateField(db_index=True)
    class_section = models.ForeignKey(
        ClassSection,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="saturday_overrides",
    )
    mode = models.CharField(max_length=32, choices=SaturdayOverrideMode.choices)
    follow_weekday = models.PositiveSmallIntegerField(
        null=True, blank=True, validators=[MinValueValidator(0), MaxValueValidator(4)]
    )
    custom_timetable_version = models.ForeignKey(
        TimetableVersion,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="saturday_overrides",
    )
    reason = models.CharField(max_length=255, blank=True, default="")
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
    )

    class Meta:
        db_table = "timetable_saturday_override"
        ordering = ["-academic_date"]
        constraints = [
            models.UniqueConstraint(
                fields=["university", "academic_date", "class_section"],
                name="uq_saturday_override_univ_date_class",
            )
        ]

    def __str__(self) -> str:
        return f"{self.academic_date} -> {self.mode}"
