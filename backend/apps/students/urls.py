from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.students.views import StudentEnrollmentViewSet, StudentViewSet

router = DefaultRouter()
router.register("enrollments", StudentEnrollmentViewSet, basename="enrollment")
router.register("", StudentViewSet, basename="student")

urlpatterns = [path("", include(router.urls))]
