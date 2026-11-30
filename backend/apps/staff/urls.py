from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.staff.views import StaffProfileViewSet

router = DefaultRouter()
router.register("", StaffProfileViewSet, basename="staff")

urlpatterns = [path("", include(router.urls))]
