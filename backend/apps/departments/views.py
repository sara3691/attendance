from rest_framework import permissions, viewsets
from rest_framework.exceptions import PermissionDenied

from apps.accounts.permissions import (
    IsTeachingStaffOrAbove,
    IsUniversityAdmin,
    get_scoped_department_ids,
    get_scoped_university_ids,
)
from apps.audit.models import AuditAction
from apps.audit.services import record_audit_log
from apps.departments.models import Department
from apps.departments.serializers import DepartmentSerializer


class DepartmentViewSet(viewsets.ModelViewSet):
    serializer_class = DepartmentSerializer

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        return [IsUniversityAdmin()]

    def get_queryset(self):
        qs = Department.objects.select_related("university").all()
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None:
            qs = qs.filter(university_id__in=univ_ids)
        dept_ids = get_scoped_department_ids(self.request.user)
        if dept_ids is not None:
            qs = qs.filter(id__in=dept_ids)
        university_param = self.request.query_params.get("university")
        if university_param:
            qs = qs.filter(university_id=university_param)
        return qs

    def perform_create(self, serializer):
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None and serializer.validated_data["university"].id not in univ_ids:
            raise PermissionDenied("Cannot create department in another university.")
        obj = serializer.save()
        record_audit_log(
            actor=self.request.user,
            action=AuditAction.CREATE,
            entity_type="Department",
            entity_id=obj.id,
            after_state={"name": obj.name, "code": obj.code},
            request=self.request,
        )

    def perform_destroy(self, instance):
        instance.soft_delete(user=self.request.user)
        record_audit_log(
            actor=self.request.user,
            action=AuditAction.DELETE,
            entity_type="Department",
            entity_id=instance.id,
            request=self.request,
        )
