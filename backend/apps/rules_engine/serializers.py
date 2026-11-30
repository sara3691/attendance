from decimal import Decimal

from rest_framework import serializers

from apps.rules_engine.models import AcademicRule, RuleAssignment, RuleVersion


def _validate_rule_config(value: dict) -> dict:
    if not isinstance(value, dict):
        raise serializers.ValidationError("config must be a JSON object.")
    for key in (
        "min_required_percentage",
        "attendance_internal_max",
        "test1_max_marks",
        "test2_max_marks",
        "assessment_internal_max",
    ):
        if key in value:
            try:
                num = Decimal(str(value[key]))
                if num < 0:
                    raise ValueError()
            except Exception:
                raise serializers.ValidationError(f"{key} must be a non-negative number.")
    return value


class RuleVersionSerializer(serializers.ModelSerializer):
    rule_name = serializers.CharField(source="academic_rule.name", read_only=True)

    class Meta:
        model = RuleVersion
        fields = [
            "id",
            "academic_rule",
            "rule_name",
            "version_number",
            "effective_from",
            "config",
            "created_at",
        ]
        read_only_fields = ["id", "version_number", "created_at"]

    def validate_config(self, value: dict) -> dict:
        return _validate_rule_config(value)


class AcademicRuleSerializer(serializers.ModelSerializer):
    versions = RuleVersionSerializer(many=True, read_only=True)

    class Meta:
        model = AcademicRule
        fields = ["id", "university", "name", "rule_type", "is_active", "versions", "created_at"]
        read_only_fields = ["id", "created_at"]


class RuleVersionCreateSerializer(serializers.Serializer):
    effective_from = serializers.DateField()
    config = serializers.DictField()

    def validate_config(self, value: dict) -> dict:
        return _validate_rule_config(value)


class RuleAssignmentSerializer(serializers.ModelSerializer):
    rule_name = serializers.CharField(source="rule_version.academic_rule.name", read_only=True)
    version_number = serializers.IntegerField(source="rule_version.version_number", read_only=True)

    class Meta:
        model = RuleAssignment
        fields = [
            "id",
            "rule_version",
            "rule_name",
            "version_number",
            "academic_year",
            "semester",
            "course",
            "class_section",
            "subject",
            "is_active",
            "created_at",
        ]
        read_only_fields = ["id", "created_at"]
