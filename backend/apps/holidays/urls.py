from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.holidays.views import HolidayViewSet, LeaveRequestViewSet

router = DefaultRouter()
router.register("leaves", LeaveRequestViewSet, basename="leave-request")
router.register("holidays", HolidayViewSet, basename="holiday")

urlpatterns = [path("", include(router.urls))]
