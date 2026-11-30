from django.contrib import admin

from apps.students.models import Student, StudentEnrollment

admin.site.register(Student)
admin.site.register(StudentEnrollment)
