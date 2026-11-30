from django.db import models
from django.db.models import Q

from common.models import SoftDeleteModel


class University(SoftDeleteModel):
    name = models.CharField(max_length=200)
    code = models.CharField(max_length=32)
    timezone = models.CharField(max_length=64, default="Asia/Kolkata")
    address = models.TextField(blank=True, default="")
    contact_email = models.EmailField(blank=True, default="")
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "university_university"
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(
                fields=["code"],
                condition=Q(is_deleted=False),
                name="uq_university_active_code",
            )
        ]

    def __str__(self) -> str:
        return f"{self.name} ({self.code})"
