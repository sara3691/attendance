from rest_framework import serializers

from apps.accounts.models import RoleChoices
from apps.staff.models import StaffProfile


class StaffProfileSerializer(serializers.ModelSerializer):
    full_name = serializers.CharField(source="user.full_name", read_only=True)
    email = serializers.EmailField(source="user.email", read_only=True)
    username = serializers.CharField(source="user.username", read_only=True)
    department_name = serializers.CharField(source="department.name", read_only=True)

    class Meta:
        model = StaffProfile
        fields = [
            "id",
            "user",
            "username",
            "email",
            "full_name",
            "university",
            "department",
            "department_name",
            "employee_code",
            "designation",
            "phone",
            "is_active",
            "created_at",
        ]
        read_only_fields = ["id", "user", "university", "created_at"]


class StaffCreateSerializer(serializers.Serializer):
    email = serializers.EmailField()
    username = serializers.CharField(max_length=64)
    full_name = serializers.CharField(max_length=150)
    password = serializers.CharField(write_only=True, min_length=10)
    department = serializers.UUIDField()
    employee_code = serializers.CharField(max_length=64)
    designation = serializers.CharField(max_length=100, required=False, default="Assistant Professor")
    phone = serializers.CharField(max_length=32, required=False, allow_blank=True, default="")
    role = serializers.ChoiceField(
        choices=[RoleChoices.TEACHING_STAFF, RoleChoices.DEPARTMENT_ADMIN],
        default=RoleChoices.TEACHING_STAFF,
    )
