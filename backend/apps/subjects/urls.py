from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.subjects.views import StaffSubjectAssignmentViewSet, SubjectViewSet

router = DefaultRouter()
router.register("subjects", SubjectViewSet, basename="subject")
router.register("staff-assignments", StaffSubjectAssignmentViewSet, basename="staff-assignment")

urlpatterns = [path("", include(router.urls))]
