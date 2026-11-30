from django.db.models import Q
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from apps.accounts.models import RoleChoices
from apps.accounts.permissions import (
    IsDepartmentAdminOrAbove,
    IsTeachingStaffOrAbove,
    get_scoped_department_ids,
    get_scoped_university_ids,
    get_user_roles,
)
from apps.audit.models import AuditAction
from apps.audit.services import record_audit_log
from apps.staff.models import StaffProfile
from apps.substitutions.models import SubstituteRequest
from apps.substitutions.serializers import SubstituteRequestSerializer, SubstituteReviewSerializer
from apps.substitutions.services import review_substitute_request


class SubstituteRequestViewSet(viewsets.ModelViewSet):
    serializer_class = SubstituteRequestSerializer
    permission_classes = [IsTeachingStaffOrAbove]

    def get_queryset(self):
        qs = SubstituteRequest.objects.select_related(
            "requesting_staff__user",
            "proposed_substitute__user",
            "timetable_session__subject",
            "timetable_session__timetable_version__class_section__course__department",
        ).all()
        user = self.request.user
        roles = get_user_roles(user)
        if roles == {RoleChoices.TEACHING_STAFF}:
            return qs.filter(Q(requesting_staff__user=user) | Q(proposed_substitute__user=user))
        univ_ids = get_scoped_university_ids(user)
        if univ_ids is not None:
            qs = qs.filter(requesting_staff__university_id__in=univ_ids)
        dept_ids = get_scoped_department_ids(user)
        if dept_ids is not None:
            qs = qs.filter(
                timetable_session__timetable_version__class_section__course__department_id__in=dept_ids
            )
        return qs

    def perform_create(self, serializer):
        staff_profile = StaffProfile.objects.filter(user=self.request.user).first()
        if not staff_profile:
            raise ValidationError("Authenticated user does not have an active StaffProfile.")
        session = serializer.validated_data["timetable_session"]
        if session.staff_id != staff_profile.id:
            raise PermissionDenied("You can only request a substitute for your own scheduled timetable session.")
        obj = serializer.save(requesting_staff=staff_profile)
        record_audit_log(
            actor=self.request.user,
            action=AuditAction.CREATE,
            entity_type="SubstituteRequest",
            entity_id=obj.id,
            after_state={"academic_date": str(obj.academic_date), "timetable_session_id": str(session.id)},
            request=self.request,
        )

    @action(detail=True, methods=["post"], permission_classes=[IsDepartmentAdminOrAbove])
    def review(self, request, pk=None):
        sub_req = self.get_object()
        dept_ids = get_scoped_department_ids(request.user)
        if (
            dept_ids is not None
            and sub_req.timetable_session.timetable_version.class_section.course.department_id not in dept_ids
        ):
            raise PermissionDenied("Cannot review substitute request for another department.")
        serializer = SubstituteReviewSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        updated = review_substitute_request(
            sub_request=sub_req,
            decision=serializer.validated_data["decision"],
            reviewer=request.user,
            remarks=serializer.validated_data.get("remarks", ""),
            request=request,
        )
        return Response(SubstituteRequestSerializer(updated).data, status=status.HTTP_200_OK)
