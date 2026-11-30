from django.db import models
from django.db.models import Q

from apps.university.models import University
from common.models import SoftDeleteModel


class Department(SoftDeleteModel):
    university = models.ForeignKey(University, on_delete=models.PROTECT, related_name="departments")
    name = models.CharField(max_length=150)
    code = models.CharField(max_length=32)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "departments_department"
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(
                fields=["university", "code"],
                condition=Q(is_deleted=False),
                name="uq_department_univ_active_code",
            )
        ]

    def __str__(self) -> str:
        return f"{self.code} - {self.name}"
