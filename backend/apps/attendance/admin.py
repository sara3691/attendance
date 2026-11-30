from django.contrib import admin

from apps.attendance.models import AttendanceCorrectionLog, AttendanceSession, StudentAttendance

admin.site.register(AttendanceSession)
admin.site.register(StudentAttendance)
admin.site.register(AttendanceCorrectionLog)
