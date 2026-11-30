from django.contrib import admin
from django.urls import include, path
from drf_spectacular.views import SpectacularAPIView, SpectacularSwaggerView

from common.views import LivenessCheckView, ReadinessCheckView

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/v1/health/live/", LivenessCheckView.as_view(), name="health-live"),
    path("api/v1/health/ready/", ReadinessCheckView.as_view(), name="health-ready"),
    path("api/v1/schema/", SpectacularAPIView.as_view(), name="schema"),
    path("api/v1/docs/", SpectacularSwaggerView.as_view(url_name="schema"), name="swagger-ui"),
    path("api/v1/auth/", include("apps.accounts.urls")),
    path("api/v1/universities/", include("apps.university.urls")),
    path("api/v1/departments/", include("apps.departments.urls")),
    path("api/v1/", include("apps.academics.urls")),
    path("api/v1/staff/", include("apps.staff.urls")),
    path("api/v1/students/", include("apps.students.urls")),
    path("api/v1/imports/", include("apps.imports.urls")),
    path("api/v1/", include("apps.subjects.urls")),
    path("api/v1/timetable/", include("apps.timetable.urls")),
    path("api/v1/", include("apps.holidays.urls")),
    path("api/v1/substitutions/", include("apps.substitutions.urls")),
    path("api/v1/attendance/", include("apps.attendance.urls")),
    path("api/v1/rules/", include("apps.rules_engine.urls")),
    path("api/v1/assessments/", include("apps.internal_assessment.urls")),
    path("api/v1/reports/", include("apps.reports.urls")),
    path("api/v1/audit-logs/", include("apps.audit.urls")),
    path("api/v1/notifications/", include("apps.notifications.urls")),
]
