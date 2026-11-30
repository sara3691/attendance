from django.contrib import admin

from apps.subjects.models import StaffSubjectAssignment, Subject

admin.site.register(Subject)
admin.site.register(StaffSubjectAssignment)
