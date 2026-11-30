from datetime import date, datetime
from zoneinfo import ZoneInfo

from django.conf import settings
from django.utils import timezone


def get_university_tz() -> ZoneInfo:
    return ZoneInfo(getattr(settings, "TIME_ZONE", "Asia/Kolkata"))


def get_university_now() -> datetime:
    return timezone.now().astimezone(get_university_tz())


def get_university_today() -> date:
    return get_university_now().date()
