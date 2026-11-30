from django.contrib import admin

from apps.university.models import University


@admin.register(University)
class UniversityAdmin(admin.ModelAdmin):
    list_display = ("name", "code", "timezone", "is_active")
    search_fields = ("name", "code")
