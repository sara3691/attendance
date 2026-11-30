from django.shortcuts import get_object_or_404
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from apps.accounts.models import RoleChoices
from apps.accounts.permissions import (
    IsDepartmentAdminOrAbove,
    IsTeachingStaffOrAbove,
    get_scoped_department_ids,
    get_scoped_university_ids,
    get_user_roles,
)
from apps.accounts.serializers import AdminResetPasswordSerializer
from apps.accounts.services import admin_reset_user_password
from apps.audit.models import AuditAction
from apps.audit.services import record_audit_log
from apps.departments.models import Department
from apps.staff.models import StaffProfile
from apps.staff.serializers import StaffCreateSerializer, StaffProfileSerializer
from apps.staff.services import create_staff_member


class StaffProfileViewSet(viewsets.ModelViewSet):
    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        return [IsDepartmentAdminOrAbove()]

    def get_serializer_class(self):
        if self.action == "create":
            return StaffCreateSerializer
        return StaffProfileSerializer

    def get_queryset(self):
        qs = StaffProfile.objects.select_related("user", "department", "university").all()
        user = self.request.user
        roles = get_user_roles(user)
        if roles == {RoleChoices.TEACHING_STAFF}:
            return qs.filter(user=user)
        univ_ids = get_scoped_university_ids(user)
        if univ_ids is not None:
            qs = qs.filter(university_id__in=univ_ids)
        dept_ids = get_scoped_department_ids(user)
        if dept_ids is not None:
            qs = qs.filter(department_id__in=dept_ids)
        dept_param = self.request.query_params.get("department")
        if dept_param:
            qs = qs.filter(department_id=dept_param)
        return qs

    def create(self, request, *args, **kwargs):
        serializer = StaffCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        department = get_object_or_404(Department, id=data["department"])

        univ_ids = get_scoped_university_ids(request.user)
        if univ_ids is not None and department.university_id not in univ_ids:
            raise PermissionDenied("Cannot create staff in another university.")

        dept_ids = get_scoped_department_ids(request.user)
        if dept_ids is not None:
            if department.id not in dept_ids:
                raise PermissionDenied("Cannot create staff in another department.")
            if data["role"] == RoleChoices.DEPARTMENT_ADMIN:
                raise PermissionDenied("Department Admin cannot create another Department Admin.")

        profile = create_staff_member(
            email=data["email"],
            username=data["username"],
            full_name=data["full_name"],
            password=data["password"],
            department=department,
            employee_code=data["employee_code"],
            designation=data.get("designation", "Assistant Professor"),
            phone=data.get("phone", ""),
            role=data.get("role", RoleChoices.TEACHING_STAFF),
            actor=request.user,
            request=request,
        )
        return Response(StaffProfileSerializer(profile).data, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=["get"], url_path="colleagues", permission_classes=[IsTeachingStaffOrAbove])
    def colleagues(self, request):
        """Returns active staff colleagues within the user's university for substitution selection."""
        qs = StaffProfile.objects.select_related("user", "department").filter(is_active=True)
        univ_ids = get_scoped_university_ids(request.user)
        if univ_ids is not None:
            qs = qs.filter(university_id__in=univ_ids)
        data = [
            {
                "id": str(sp.id),
                "full_name": sp.user.full_name,
                "employee_code": sp.employee_code,
                "designation": sp.designation,
                "department_name": sp.department.name,
            }
            for sp in qs.order_by("user__full_name")
        ]
        return Response(data)

    @action(
        detail=True,
        methods=["post"],
        url_path="reset-password",
        permission_classes=[IsDepartmentAdminOrAbove],
    )
    def reset_password(self, request, pk=None):
        """Resets a staff member's password and unlocks their account (audited)."""
        self.throttle_scope = "password_reset"
        staff_profile = self.get_object()
        univ_ids = get_scoped_university_ids(request.user)
        if univ_ids is not None and staff_profile.university_id not in univ_ids:
            raise PermissionDenied("Cannot reset password for staff in another university.")

        dept_ids = get_scoped_department_ids(request.user)
        if dept_ids is not None:
            if staff_profile.department_id not in dept_ids:
                raise PermissionDenied("Cannot reset password for staff in another department.")
            target_roles = get_user_roles(staff_profile.user)
            if target_roles & {RoleChoices.SUPER_ADMIN, RoleChoices.UNIVERSITY_ADMIN, RoleChoices.DEPARTMENT_ADMIN}:
                raise PermissionDenied("Department Admin can only reset passwords for Teaching Staff.")

        serializer = AdminResetPasswordSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        admin_reset_user_password(
            target_user=staff_profile.user,
            new_password=serializer.validated_data["new_password"],
            actor=request.user,
            reason=serializer.validated_data.get("reason", ""),
            request=request,
        )
        return Response(
            {"detail": f"Password reset successfully for {staff_profile.user.username}."},
            status=status.HTTP_200_OK,
        )

    def perform_destroy(self, instance):
        instance.soft_delete(user=self.request.user)
        record_audit_log(
            actor=self.request.user,
            action=AuditAction.DELETE,
            entity_type="StaffProfile",
            entity_id=instance.id,
            request=self.request,
        )
