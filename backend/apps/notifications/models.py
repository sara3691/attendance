from django.conf import settings
from django.db import models

from common.models import TimeStampedModel


class NotificationCategory(models.TextChoices):
    ATTENDANCE = "ATTENDANCE", "Attendance"
    LEAVE = "LEAVE", "Leave"
    SUBSTITUTE = "SUBSTITUTE", "Substitute"
    IMPORT = "IMPORT", "Excel Import"
    ASSESSMENT = "ASSESSMENT", "Internal Assessment"
    SYSTEM = "SYSTEM", "System"


class Notification(TimeStampedModel):
    recipient = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="notifications"
    )
    title = models.CharField(max_length=150)
    message = models.TextField()
    category = models.CharField(
        max_length=24, choices=NotificationCategory.choices, default=NotificationCategory.SYSTEM
    )
    is_read = models.BooleanField(default=False, db_index=True)
    link = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        db_table = "notifications_notification"
        ordering = ["-created_at"]

    def __str__(self) -> str:
        return f"Notify({self.recipient.username}): {self.title}"
