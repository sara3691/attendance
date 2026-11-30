from rest_framework import serializers

from apps.accounts.models import RoleAssignment, RoleChoices, User


class RoleAssignmentSerializer(serializers.ModelSerializer):
    class Meta:
        model = RoleAssignment
        fields = ["id", "role", "university_id", "department_id", "is_active"]
        read_only_fields = ["id"]


class UserMeSerializer(serializers.ModelSerializer):
    roles = serializers.SerializerMethodField()
    role_assignments = RoleAssignmentSerializer(many=True, read_only=True)

    class Meta:
        model = User
        fields = ["id", "username", "email", "full_name", "is_active", "roles", "role_assignments"]
        read_only_fields = fields

    def get_roles(self, obj: User) -> list[str]:
        if obj.is_superuser:
            return [RoleChoices.SUPER_ADMIN]
        return list(
            obj.role_assignments.filter(is_active=True).values_list("role", flat=True).distinct()
        )


class LoginSerializer(serializers.Serializer):
    identifier = serializers.CharField(max_length=254)
    password = serializers.CharField(write_only=True, style={"input_type": "password"})


class ChangePasswordSerializer(serializers.Serializer):
    current_password = serializers.CharField(write_only=True)
    new_password = serializers.CharField(write_only=True, min_length=10)


class AdminResetPasswordSerializer(serializers.Serializer):
    new_password = serializers.CharField(write_only=True, min_length=10)
    reason = serializers.CharField(max_length=255, required=False, allow_blank=True, default="")


class UserCreateSerializer(serializers.Serializer):
    email = serializers.EmailField()
    username = serializers.CharField(max_length=64)
    full_name = serializers.CharField(max_length=150)
    password = serializers.CharField(write_only=True, min_length=10)
    role = serializers.ChoiceField(choices=RoleChoices.choices, default=RoleChoices.TEACHING_STAFF)
    university_id = serializers.UUIDField(required=False, allow_null=True)
    department_id = serializers.UUIDField(required=False, allow_null=True)


class UserListSerializer(serializers.ModelSerializer):
    role_assignments = RoleAssignmentSerializer(many=True, read_only=True)

    class Meta:
        model = User
        fields = ["id", "username", "email", "full_name", "is_active", "role_assignments", "created_at"]
        read_only_fields = ["id", "created_at"]
