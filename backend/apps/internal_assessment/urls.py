from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.internal_assessment.views import InternalAssessmentCycleViewSet

router = DefaultRouter()
router.register("cycles", InternalAssessmentCycleViewSet, basename="assessment-cycle")

urlpatterns = [path("", include(router.urls))]
