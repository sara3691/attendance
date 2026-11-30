from rest_framework import serializers

from apps.audit.models import AuditLog


class AuditLogSerializer(serializers.ModelSerializer):
    actor_username = serializers.CharField(source="actor.username", read_only=True, default=None)
    actor_name = serializers.CharField(source="actor.full_name", read_only=True, default=None)

    class Meta:
        model = AuditLog
        fields = [
            "id",
            "actor",
            "actor_username",
            "actor_name",
            "action",
            "entity_type",
            "entity_id",
            "before_state",
            "after_state",
            "reason",
            "ip_address",
            "request_id",
            "created_at",
        ]
        read_only_fields = fields
