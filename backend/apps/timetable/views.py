from django.shortcuts import get_object_or_404
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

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
from apps.timetable.models import (
    PeriodTemplate,
    SaturdayOverride,
    TimetableConfiguration,
    TimetableSession,
    TimetableStatus,
    TimetableVersion,
)
from apps.timetable.serializers import (
    PeriodTemplateSerializer,
    SaturdayOverrideSerializer,
    TimetableConfigurationSerializer,
    TimetableSessionSerializer,
    TimetableVersionCreateSerializer,
    TimetableVersionSerializer,
)
from apps.timetable.services import (
    clone_version_to_draft,
    create_timetable_version,
    publish_timetable_version,
)
from common.timezone import get_university_today


class TimetableConfigurationViewSet(viewsets.ModelViewSet):
    serializer_class = TimetableConfigurationSerializer

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        return [IsUniversityAdmin()]

    def get_queryset(self):
        qs = TimetableConfiguration.objects.select_related("university").all()
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None:
            qs = qs.filter(university_id__in=univ_ids)
        return qs


class PeriodTemplateViewSet(viewsets.ModelViewSet):
    serializer_class = PeriodTemplateSerializer

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        return [IsUniversityAdmin()]

    def get_queryset(self):
        qs = PeriodTemplate.objects.select_related("university").all()
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None:
            qs = qs.filter(university_id__in=univ_ids)
        return qs

    def perform_destroy(self, instance):
        instance.soft_delete(user=self.request.user)


class TimetableVersionViewSet(viewsets.ModelViewSet):
    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        return [IsDepartmentAdminOrAbove()]

    def get_serializer_class(self):
        if self.action == "create":
            return TimetableVersionCreateSerializer
        return TimetableVersionSerializer

    def get_queryset(self):
        qs = (
            TimetableVersion.objects.select_related(
                "class_section__course__department", "class_section__semester"
            )
            .prefetch_related(
                "sessions__subject",
                "sessions__staff__user",
                "sessions__timetable_version__class_section__course",
                "sessions__timetable_version__class_section__semester",
            )
            .all()
        )
        user = self.request.user
        roles = get_user_roles(user)
        if roles == {RoleChoices.TEACHING_STAFF}:
            return qs.filter(
                status=TimetableStatus.PUBLISHED,
                class_section__staff_assignments__staff__user=user,
                class_section__staff_assignments__is_active=True,
                class_section__staff_assignments__is_deleted=False,
            ).distinct()
        univ_ids = get_scoped_university_ids(user)
        if univ_ids is not None:
            qs = qs.filter(class_section__course__department__university_id__in=univ_ids)
        dept_ids = get_scoped_department_ids(user)
        if dept_ids is not None:
            qs = qs.filter(class_section__course__department_id__in=dept_ids)
        class_param = self.request.query_params.get("class_section")
        if class_param:
            qs = qs.filter(class_section_id=class_param)
        return qs

    def create(self, request, *args, **kwargs):
        serializer = TimetableVersionCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        cls = get_object_or_404(ClassSection, id=serializer.validated_data["class_section"])
        dept_ids = get_scoped_department_ids(request.user)
        if dept_ids is not None and cls.course.department_id not in dept_ids:
            raise PermissionDenied("Cannot create timetable for another department's class.")
        version = create_timetable_version(
            class_section=cls,
            is_saturday_custom=serializer.validated_data["is_saturday_custom"],
            notes=serializer.validated_data.get("notes", ""),
        )
        return Response(TimetableVersionSerializer(version).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["get"])
    def preview(self, request, pk=None):
        version = self.get_object()
        return Response(TimetableVersionSerializer(version).data)

    @action(detail=True, methods=["post"])
    def publish(self, request, pk=None):
        version = self.get_object()
        dept_ids = get_scoped_department_ids(request.user)
        if dept_ids is not None and version.class_section.course.department_id not in dept_ids:
            raise PermissionDenied("Cannot publish timetable outside your department.")
        published = publish_timetable_version(version=version, actor=request.user, request=request)
        return Response(TimetableVersionSerializer(published).data, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path="clone-draft")
    def clone_draft(self, request, pk=None):
        version = self.get_object()
        dept_ids = get_scoped_department_ids(request.user)
        if dept_ids is not None and version.class_section.course.department_id not in dept_ids:
            raise PermissionDenied("Cannot clone timetable outside your department.")
        draft = clone_version_to_draft(source_version=version)
        return Response(TimetableVersionSerializer(draft).data, status=status.HTTP_201_CREATED)


class TimetableSessionViewSet(viewsets.ModelViewSet):
    serializer_class = TimetableSessionSerializer

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        return [IsDepartmentAdminOrAbove()]

    def get_queryset(self):
        qs = TimetableSession.objects.select_related(
            "timetable_version__class_section__course__department",
            "timetable_version__class_section__semester",
            "subject",
            "staff__user",
        ).all()
        user = self.request.user
        roles = get_user_roles(user)
        if roles == {RoleChoices.TEACHING_STAFF}:
            return qs.filter(
                timetable_version__status=TimetableStatus.PUBLISHED,
                staff__user=user,
            )
        univ_ids = get_scoped_university_ids(user)
        if univ_ids is not None:
            qs = qs.filter(timetable_version__class_section__course__department__university_id__in=univ_ids)
        dept_ids = get_scoped_department_ids(user)
        if dept_ids is not None:
            qs = qs.filter(timetable_version__class_section__course__department_id__in=dept_ids)
        version_param = self.request.query_params.get("timetable_version")
        if version_param:
            qs = qs.filter(timetable_version_id=version_param)
        return qs

    def perform_create(self, serializer):
        version = serializer.validated_data["timetable_version"]
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None and version.class_section.course.department.university_id not in univ_ids:
            raise PermissionDenied("Cannot edit timetable sessions outside your university.")
        dept_ids = get_scoped_department_ids(self.request.user)
        if dept_ids is not None and version.class_section.course.department_id not in dept_ids:
            raise PermissionDenied("Cannot edit timetable sessions outside your department.")
        serializer.save()

    def perform_destroy(self, instance):
        if instance.timetable_version.status != TimetableStatus.DRAFT:
            raise ValidationError("Cannot delete sessions from a PUBLISHED or ARCHIVED timetable version.")
        instance.delete()


class SaturdayOverrideViewSet(viewsets.ModelViewSet):
    serializer_class = SaturdayOverrideSerializer

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        return [IsDepartmentAdminOrAbove()]

    def get_queryset(self):
        qs = SaturdayOverride.objects.select_related("university", "class_section").all()
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None:
            qs = qs.filter(university_id__in=univ_ids)
        return qs

    def perform_create(self, serializer):
        cls = serializer.validated_data.get("class_section")
        dept_ids = get_scoped_department_ids(self.request.user)
        if dept_ids is not None:
            if not cls or cls.course.department_id not in dept_ids:
                raise PermissionDenied("Department Admin can only configure Saturday overrides for their own department classes.")
        serializer.save(created_by=self.request.user)


class MyPersonalTimetableView(APIView):
    """Returns the authenticated Teaching Staff member's published weekly schedule & upcoming Saturday overrides."""

    permission_classes = [IsTeachingStaffOrAbove]

    def get(self, request):
        sessions = (
            TimetableSession.objects.select_related(
                "timetable_version__class_section__course",
                "timetable_version__class_section__semester",
                "subject",
                "staff__user",
            )
            .filter(
                timetable_version__status=TimetableStatus.PUBLISHED,
                staff__user=request.user,
                is_break=False,
            )
            .order_by("day_of_week", "period_number")
        )
        today = get_university_today()
        overrides_qs = SaturdayOverride.objects.filter(academic_date__gte=today).order_by("academic_date")
        univ_ids = get_scoped_university_ids(request.user)
        if univ_ids is not None:
            overrides_qs = overrides_qs.filter(university_id__in=univ_ids)
        overrides = overrides_qs[:10]
        from apps.substitutions.models import SubstituteApproval
        from apps.substitutions.serializers import SubstituteApprovalSerializer

        sub_approvals = SubstituteApproval.objects.select_related(
            "timetable_session__subject",
            "timetable_session__staff__user",
            "timetable_session__timetable_version__class_section__course",
            "timetable_session__timetable_version__class_section__semester",
            "approved_substitute__user",
        ).filter(
            approved_substitute__user=request.user,
            valid_date__gte=today,
            is_used=False,
        )
        return Response(
            {
                "sessions": TimetableSessionSerializer(sessions, many=True).data,
                "saturday_overrides": SaturdayOverrideSerializer(overrides, many=True).data,
                "substitute_assignments": [
                    {
                        **SubstituteApprovalSerializer(a).data,
                        "timetable_session": TimetableSessionSerializer(a.timetable_session).data,
                    }
                    for a in sub_approvals
                ],
            }
        )
