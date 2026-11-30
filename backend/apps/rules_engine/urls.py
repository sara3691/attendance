from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.rules_engine.views import AcademicRuleViewSet, RuleAssignmentViewSet

router = DefaultRouter()
router.register("assignments", RuleAssignmentViewSet, basename="rule-assignment")
router.register("", AcademicRuleViewSet, basename="academic-rule")

urlpatterns = [path("", include(router.urls))]
