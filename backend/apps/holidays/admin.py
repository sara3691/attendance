from django.contrib import admin

from apps.holidays.models import Holiday, LeaveRequest

admin.site.register(LeaveRequest)
admin.site.register(Holiday)
