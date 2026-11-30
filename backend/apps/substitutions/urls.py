from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.substitutions.views import SubstituteRequestViewSet

router = DefaultRouter()
router.register("", SubstituteRequestViewSet, basename="substitute-request")

urlpatterns = [path("", include(router.urls))]
