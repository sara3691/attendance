from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.academics.views import (
    AcademicYearViewSet,
    ClassSectionViewSet,
    CourseViewSet,
    SemesterViewSet,
)

router = DefaultRouter()
router.register("courses", CourseViewSet, basename="course")
router.register("academic-years", AcademicYearViewSet, basename="academic-year")
router.register("semesters", SemesterViewSet, basename="semester")
router.register("classes", ClassSectionViewSet, basename="class-section")

urlpatterns = [path("", include(router.urls))]
