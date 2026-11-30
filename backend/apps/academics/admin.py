from django.contrib import admin

from apps.academics.models import AcademicYear, ClassSection, Course, Semester

admin.site.register(Course)
admin.site.register(AcademicYear)
admin.site.register(Semester)
admin.site.register(ClassSection)
