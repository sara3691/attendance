from django.conf import settings
from django.db import models
from django.db.models import Q

from apps.departments.models import Department
from apps.university.models import University
from common.models import SoftDeleteModel


class StaffProfile(SoftDeleteModel):
    user = models.OneToOneField(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="staff_profile"
    )
    university = models.ForeignKey(University, on_delete=models.PROTECT, related_name="staff_members")
    department = models.ForeignKey(Department, on_delete=models.PROTECT, related_name="staff_members")
    employee_code = models.CharField(max_length=64)
    designation = models.CharField(max_length=100, blank=True, default="Assistant Professor")
    phone = models.CharField(max_length=32, blank=True, default="")
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "staff_profile"
        ordering = ["user__full_name"]
        constraints = [
            models.UniqueConstraint(
                fields=["university", "employee_code"],
                condition=Q(is_deleted=False),
                name="uq_staff_univ_employee_code",
            )
        ]

    def __str__(self) -> str:
        return f"{self.employee_code} - {self.user.full_name}"
