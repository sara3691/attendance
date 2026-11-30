from django.contrib import admin

from apps.departments.models import Department


@admin.register(Department)
class DepartmentAdmin(admin.ModelAdmin):
    list_display = ("code", "name", "university", "is_active")
    list_filter = ("university", "is_active")
    search_fields = ("name", "code")
