from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.timetable.views import (
    MyPersonalTimetableView,
    PeriodTemplateViewSet,
    SaturdayOverrideViewSet,
    TimetableConfigurationViewSet,
    TimetableSessionViewSet,
    TimetableVersionViewSet,
)

router = DefaultRouter()
router.register("configs", TimetableConfigurationViewSet, basename="timetable-config")
router.register("period-templates", PeriodTemplateViewSet, basename="period-template")
router.register("versions", TimetableVersionViewSet, basename="timetable-version")
router.register("sessions", TimetableSessionViewSet, basename="timetable-session")
router.register("saturday-overrides", SaturdayOverrideViewSet, basename="saturday-override")

urlpatterns = [
    path("my-schedule/", MyPersonalTimetableView.as_view(), name="timetable-my-schedule"),
    path("", include(router.urls)),
]
