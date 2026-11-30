from rest_framework import generics

from apps.accounts.permissions import IsUniversityAdmin, get_scoped_university_ids
from apps.audit.models import AuditLog
from apps.audit.serializers import AuditLogSerializer


class AuditLogListView(generics.ListAPIView):
    """Read-only audit trail restricted to University Admin and Super Admin."""

    permission_classes = [IsUniversityAdmin]
    serializer_class = AuditLogSerializer

    def get_queryset(self):
        qs = AuditLog.objects.select_related("actor").all()
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None:
            qs = qs.filter(actor__role_assignments__university_id__in=univ_ids).distinct()
        action_param = self.request.query_params.get("action")
        if action_param:
            qs = qs.filter(action=action_param)
        entity_param = self.request.query_params.get("entity_type")
        if entity_param:
            qs = qs.filter(entity_type__icontains=entity_param.strip())
        return qs
