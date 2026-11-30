from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.university.views import UniversityViewSet

router = DefaultRouter()
router.register("", UniversityViewSet, basename="university")

urlpatterns = [path("", include(router.urls))]
