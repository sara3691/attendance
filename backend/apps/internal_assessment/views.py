from django.db.models import Exists, OuterRef
from django.shortcuts import get_object_or_404
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from apps.academics.models import ClassSection
from apps.accounts.models import RoleChoices
from apps.accounts.permissions import (
    IsDepartmentAdminOrAbove,
    IsTeachingStaffOrAbove,
    IsUniversityAdmin,
    get_scoped_department_ids,
    get_scoped_university_ids,
    get_user_roles,
)
from apps.internal_assessment.models import InternalAssessmentCycle, StudentTestMark
from apps.internal_assessment.serializers import (
    CorrectMarkSerializer,
    CreateCycleSerializer,
    FinalizedResultSerializer,
    InternalAssessmentCycleSerializer,
    RecalculateCycleSerializer,
    SaveMarksSerializer,
    StudentTestMarkSerializer,
)
from apps.internal_assessment.services import (
    compute_best_of_two_preview,
    correct_test_mark,
    create_assessment_cycle,
    finalize_assessment_cycle,
    recalculate_finalized_cycle,
    save_test_marks,
)
from apps.rules_engine.models import RuleVersion
from apps.subjects.models import StaffSubjectAssignment, Subject


class InternalAssessmentCycleViewSet(viewsets.ModelViewSet):
    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        if self.action in ("save_marks",):
            return [IsTeachingStaffOrAbove()]
        if self.action in ("finalize", "recalculate"):
            return [IsUniversityAdmin()]
        return [IsDepartmentAdminOrAbove()]

    def get_serializer_class(self):
        if self.action == "create":
            return CreateCycleSerializer
        return InternalAssessmentCycleSerializer

    def get_queryset(self):
        qs = (
            InternalAssessmentCycle.objects.select_related(
                "class_section__course__department", "subject", "rule_version"
            )
            .prefetch_related("tests")
            .all()
        )
        user = self.request.user
        roles = get_user_roles(user)
        if roles == {RoleChoices.TEACHING_STAFF}:
            assigned_subquery = StaffSubjectAssignment.objects.filter(
                staff__user=user,
                class_section_id=OuterRef("class_section_id"),
                subject_id=OuterRef("subject_id"),
                is_active=True,
                is_deleted=False,
            )
            return qs.filter(Exists(assigned_subquery))
        univ_ids = get_scoped_university_ids(user)
        if univ_ids is not None:
            qs = qs.filter(class_section__course__department__university_id__in=univ_ids)
        dept_ids = get_scoped_department_ids(user)
        if dept_ids is not None:
            qs = qs.filter(class_section__course__department_id__in=dept_ids)
        return qs

    def create(self, request, *args, **kwargs):
        serializer = CreateCycleSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        cls = get_object_or_404(ClassSection, id=data["class_section"])
        dept_ids = get_scoped_department_ids(request.user)
        if dept_ids is not None and cls.course.department_id not in dept_ids:
            raise PermissionDenied("Cannot create assessment cycle outside your department.")
        subject = get_object_or_404(Subject, id=data["subject"])
        rv = get_object_or_404(RuleVersion, id=data["rule_version"])

        cycle = create_assessment_cycle(
            class_section=cls,
            subject=subject,
            rule_version=rv,
            name=data["name"],
            test1_name=data.get("test1_name"),
            test1_max_marks=data.get("test1_max_marks"),
            test2_name=data.get("test2_name"),
            test2_max_marks=data.get("test2_max_marks"),
            actor=request.user,
            request=request,
        )
        return Response(InternalAssessmentCycleSerializer(cycle).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["get"], url_path="marks")
    def list_marks(self, request, pk=None):
        cycle = self.get_object()
        marks = StudentTestMark.objects.select_related(
            "student_enrollment__student", "assessment_test"
        ).filter(assessment_test__cycle=cycle)
        return Response(StudentTestMarkSerializer(marks, many=True).data)

    @action(detail=True, methods=["post"], url_path="save-marks")
    def save_marks(self, request, pk=None):
        cycle = self.get_object()
        serializer = SaveMarksSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        save_test_marks(
            cycle=cycle,
            entries=serializer.validated_data["entries"],
            user=request.user,
            request=request,
        )
        return Response({"detail": "Test marks saved."}, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path="correct-mark", permission_classes=[IsDepartmentAdminOrAbove])
    def correct_mark(self, request, pk=None):
        cycle = self.get_object()
        dept_ids = get_scoped_department_ids(request.user)
        if dept_ids is not None and cycle.class_section.course.department_id not in dept_ids:
            raise PermissionDenied("Cannot correct marks outside your department.")
        serializer = CorrectMarkSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data
        mark = correct_test_mark(
            cycle=cycle,
            assessment_test_id=d["assessment_test"],
            student_enrollment_id=d["student_enrollment"],
            new_status=d["new_status"],
            new_marks=d.get("new_marks"),
            reason=d["reason"],
            actor=request.user,
            request=request,
        )
        return Response(StudentTestMarkSerializer(mark).data, status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"], url_path="preview")
    def preview(self, request, pk=None):
        cycle = self.get_object()
        return Response(compute_best_of_two_preview(cycle=cycle))

    @action(detail=True, methods=["post"], url_path="finalize")
    def finalize(self, request, pk=None):
        cycle = self.get_object()
        results = finalize_assessment_cycle(cycle=cycle, actor=request.user, request=request)
        return Response(FinalizedResultSerializer(results, many=True).data, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path="recalculate")
    def recalculate(self, request, pk=None):
        cycle = self.get_object()
        serializer = RecalculateCycleSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        rv = get_object_or_404(RuleVersion, id=serializer.validated_data["rule_version"])
        results = recalculate_finalized_cycle(
            cycle=cycle,
            target_rule_version=rv,
            reason=serializer.validated_data["reason"],
            actor=request.user,
            request=request,
        )
        return Response(FinalizedResultSerializer(results, many=True).data, status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"], url_path="results")
    def finalized_results(self, request, pk=None):
        cycle = self.get_object()
        qs = cycle.finalized_results.select_related("student_enrollment__student").all()
        return Response(FinalizedResultSerializer(qs, many=True).data)
