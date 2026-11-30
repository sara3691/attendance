from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from apps.accounts.permissions import (
    IsTeachingStaffOrAbove,
    IsUniversityAdmin,
    get_scoped_university_ids,
)
from apps.rules_engine.models import AcademicRule, RuleAssignment
from apps.rules_engine.serializers import (
    AcademicRuleSerializer,
    RuleAssignmentSerializer,
    RuleVersionCreateSerializer,
    RuleVersionSerializer,
)
from apps.rules_engine.services import create_rule_version


class AcademicRuleViewSet(viewsets.ModelViewSet):
    serializer_class = AcademicRuleSerializer

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        return [IsUniversityAdmin()]

    def get_queryset(self):
        qs = AcademicRule.objects.select_related("university").prefetch_related("versions").all()
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None:
            qs = qs.filter(university_id__in=univ_ids)
        return qs

    def perform_create(self, serializer):
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None and serializer.validated_data["university"].id not in univ_ids:
            raise PermissionDenied("Cannot create academic rule for another university.")
        serializer.save()

    @action(detail=True, methods=["post"], url_path="versions")
    def create_version(self, request, pk=None):
        rule = self.get_object()
        serializer = RuleVersionCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        rv = create_rule_version(
            academic_rule=rule,
            effective_from=serializer.validated_data["effective_from"],
            config=serializer.validated_data["config"],
            actor=request.user,
            request=request,
        )
        return Response(RuleVersionSerializer(rv).data, status=status.HTTP_201_CREATED)


class RuleAssignmentViewSet(viewsets.ModelViewSet):
    serializer_class = RuleAssignmentSerializer

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        return [IsUniversityAdmin()]

    def get_queryset(self):
        qs = RuleAssignment.objects.select_related(
            "rule_version__academic_rule", "academic_year", "semester", "course", "class_section", "subject"
        ).all()
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None:
            qs = qs.filter(rule_version__academic_rule__university_id__in=univ_ids)
        return qs

    def perform_create(self, serializer):
        univ_ids = get_scoped_university_ids(self.request.user)
        rv = serializer.validated_data["rule_version"]
        if univ_ids is not None and rv.academic_rule.university_id not in univ_ids:
            raise PermissionDenied("Cannot assign a rule version from another university.")
        serializer.save()
