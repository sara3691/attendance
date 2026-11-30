from rest_framework import permissions, status, viewsets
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
from apps.holidays.models import Holiday, LeaveRequest
from apps.holidays.serializers import HolidaySerializer, LeaveRequestSerializer, LeaveReviewSerializer
from apps.holidays.services import review_leave_request
from apps.staff.models import StaffProfile


class LeaveRequestViewSet(viewsets.ModelViewSet):
    serializer_class = LeaveRequestSerializer
    permission_classes = [IsTeachingStaffOrAbove]

    def get_queryset(self):
        qs = LeaveRequest.objects.select_related("staff__user", "staff__department").all()
        user = self.request.user
        roles = get_user_roles(user)
        if roles == {RoleChoices.TEACHING_STAFF}:
            return qs.filter(staff__user=user)
        univ_ids = get_scoped_university_ids(user)
        if univ_ids is not None:
            qs = qs.filter(staff__university_id__in=univ_ids)
        dept_ids = get_scoped_department_ids(user)
        if dept_ids is not None:
            qs = qs.filter(staff__department_id__in=dept_ids)
        return qs

    def perform_create(self, serializer):
        staff_profile = StaffProfile.objects.filter(user=self.request.user).first()
        if not staff_profile:
            raise ValidationError("Authenticated user does not have an active StaffProfile.")
        obj = serializer.save(staff=staff_profile)
        record_audit_log(
            actor=self.request.user,
            action=AuditAction.CREATE,
            entity_type="LeaveRequest",
            entity_id=obj.id,
            after_state={"start_date": str(obj.start_date), "end_date": str(obj.end_date)},
            request=self.request,
        )

    @action(detail=True, methods=["post"], permission_classes=[IsDepartmentAdminOrAbove])
    def review(self, request, pk=None):
        leave_req = self.get_object()
        dept_ids = get_scoped_department_ids(request.user)
        if dept_ids is not None and leave_req.staff.department_id not in dept_ids:
            raise PermissionDenied("Cannot review leave request for another department.")
        serializer = LeaveReviewSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        updated = review_leave_request(
            leave_request=leave_req,
            decision=serializer.validated_data["decision"],
            reviewer=request.user,
            remarks=serializer.validated_data.get("review_remarks", ""),
            request=request,
        )
        return Response(LeaveRequestSerializer(updated).data, status=status.HTTP_200_OK)


class HolidayViewSet(viewsets.ModelViewSet):
    serializer_class = HolidaySerializer

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        return [IsDepartmentAdminOrAbove()]

    def get_queryset(self):
        qs = Holiday.objects.select_related("university", "department", "class_section").all()
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None:
            qs = qs.filter(university_id__in=univ_ids)
        return qs

    def perform_create(self, serializer):
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None and serializer.validated_data["university"].id not in univ_ids:
            raise PermissionDenied("Cannot declare holidays for another university.")
        dept = serializer.validated_data.get("department")
        dept_ids = get_scoped_department_ids(self.request.user)
        if dept_ids is not None:
            if not dept or dept.id not in dept_ids:
                raise PermissionDenied("Department Admin can only declare holidays for their own department.")
        obj = serializer.save(created_by=self.request.user)
        record_audit_log(
            actor=self.request.user,
            action=AuditAction.CREATE,
            entity_type="Holiday",
            entity_id=obj.id,
            after_state={"date": str(obj.date), "holiday_type": obj.holiday_type, "title": obj.title},
            request=self.request,
        )

    def perform_destroy(self, instance):
        dept_ids = get_scoped_department_ids(self.request.user)
        if dept_ids is not None and (not instance.department_id or instance.department_id not in dept_ids):
            raise PermissionDenied("Cannot delete university-wide or other department holidays.")
        instance.soft_delete(user=self.request.user)
