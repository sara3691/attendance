from django.conf import settings
from django.db import models
from django.db.models import Q

from apps.academics.models import ClassSection
from apps.departments.models import Department
from apps.staff.models import StaffProfile
from apps.university.models import University
from common.models import SoftDeleteModel, TimeStampedModel


class LeaveStatus(models.TextChoices):
    PENDING = "PENDING", "Pending"
    APPROVED = "APPROVED", "Approved"
    REJECTED = "REJECTED", "Rejected"
    CANCELLED = "CANCELLED", "Cancelled"


class LeaveType(models.TextChoices):
    CASUAL = "CASUAL", "Casual Leave"
    MEDICAL = "MEDICAL", "Medical Leave"
    ON_DUTY = "ON_DUTY", "On Duty"
    EARNED = "EARNED", "Earned Leave"
    OTHER = "OTHER", "Other"


class LeaveRequest(TimeStampedModel):
    staff = models.ForeignKey(StaffProfile, on_delete=models.PROTECT, related_name="leave_requests")
    start_date = models.DateField(db_index=True)
    end_date = models.DateField(db_index=True)
    leave_type = models.CharField(max_length=20, choices=LeaveType.choices, default=LeaveType.CASUAL)
    reason = models.TextField()
    status = models.CharField(
        max_length=20, choices=LeaveStatus.choices, default=LeaveStatus.PENDING, db_index=True
    )
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="reviewed_leaves",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    review_remarks = models.TextField(blank=True, default="")

    class Meta:
        db_table = "holidays_leave_request"
        ordering = ["-created_at"]

    def __str__(self) -> str:
        return f"{self.staff.employee_code} ({self.start_date}..{self.end_date}) [{self.status}]"


class HolidayType(models.TextChoices):
    FULL_DAY = "FULL_DAY", "Full Day Holiday"
    HALF_DAY_MORNING = "HALF_DAY_MORNING", "Half Day (Morning)"
    HALF_DAY_AFTERNOON = "HALF_DAY_AFTERNOON", "Half Day (Afternoon)"
    SPECIAL_WORKING_DAY = "SPECIAL_WORKING_DAY", "Special Working Day"


class Holiday(SoftDeleteModel):
    university = models.ForeignKey(University, on_delete=models.PROTECT, related_name="holidays")
    department = models.ForeignKey(
        Department, null=True, blank=True, on_delete=models.PROTECT, related_name="holidays"
    )
    class_section = models.ForeignKey(
        ClassSection, null=True, blank=True, on_delete=models.PROTECT, related_name="holidays"
    )
    date = models.DateField(db_index=True)
    holiday_type = models.CharField(
        max_length=32, choices=HolidayType.choices, default=HolidayType.FULL_DAY
    )
    title = models.CharField(max_length=150)
    description = models.TextField(blank=True, default="")
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
    )

    class Meta:
        db_table = "holidays_holiday"
        ordering = ["-date"]
        constraints = [
            models.UniqueConstraint(
                fields=["university", "department", "class_section", "date"],
                condition=Q(is_deleted=False),
                name="uq_holiday_scope_date",
            )
        ]

    def __str__(self) -> str:
        return f"{self.date} - {self.title} ({self.holiday_type})"
