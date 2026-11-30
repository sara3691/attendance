from rest_framework import permissions, viewsets

from apps.accounts.permissions import (
    IsTeachingStaffOrAbove,
    IsUniversityAdmin,
    get_scoped_university_ids,
)
from apps.audit.models import AuditAction
from apps.audit.services import record_audit_log
from apps.university.models import University
from apps.university.serializers import UniversitySerializer


class UniversityViewSet(viewsets.ModelViewSet):
    serializer_class = UniversitySerializer

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        return [IsUniversityAdmin()]

    def get_queryset(self):
        qs = University.objects.all()
        scoped_ids = get_scoped_university_ids(self.request.user)
        if scoped_ids is not None:
            qs = qs.filter(id__in=scoped_ids)
        return qs

    def perform_create(self, serializer):
        obj = serializer.save()
        record_audit_log(
            actor=self.request.user,
            action=AuditAction.CREATE,
            entity_type="University",
            entity_id=obj.id,
            after_state={"name": obj.name, "code": obj.code},
            request=self.request,
        )

    def perform_destroy(self, instance):
        instance.soft_delete(user=self.request.user)
        record_audit_log(
            actor=self.request.user,
            action=AuditAction.DELETE,
            entity_type="University",
            entity_id=instance.id,
            request=self.request,
        )
