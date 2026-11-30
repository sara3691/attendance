from django.contrib import admin

from apps.timetable.models import (
    PeriodTemplate,
    SaturdayOverride,
    TimetableConfiguration,
    TimetableSession,
    TimetableVersion,
)

admin.site.register(TimetableConfiguration)
admin.site.register(PeriodTemplate)
admin.site.register(TimetableVersion)
admin.site.register(TimetableSession)
admin.site.register(SaturdayOverride)
