from rest_framework import serializers

from apps.substitutions.models import SubstituteApproval, SubstituteRequest
from apps.timetable.models import TimetableStatus


class SubstituteApprovalSerializer(serializers.ModelSerializer):
    approved_substitute_name = serializers.CharField(
        source="approved_substitute.user.full_name", read_only=True
    )

    class Meta:
        model = SubstituteApproval
        fields = [
            "id",
            "approved_substitute",
            "approved_substitute_name",
            "valid_date",
            "period_number",
            "is_used",
            "expires_at",
            "approved_at",
        ]


class SubstituteRequestSerializer(serializers.ModelSerializer):
    requesting_staff_name = serializers.CharField(
        source="requesting_staff.user.full_name", read_only=True
    )
    proposed_substitute_name = serializers.CharField(
        source="proposed_substitute.user.full_name", read_only=True
    )
    subject_code = serializers.CharField(source="timetable_session.subject.code", read_only=True)
    period_number = serializers.IntegerField(source="timetable_session.period_number", read_only=True)
    class_section_label = serializers.SerializerMethodField()
    approval = SubstituteApprovalSerializer(read_only=True)

    class Meta:
        model = SubstituteRequest
        fields = [
            "id",
            "requesting_staff",
            "requesting_staff_name",
            "proposed_substitute",
            "proposed_substitute_name",
            "timetable_session",
            "subject_code",
            "period_number",
            "class_section_label",
            "academic_date",
            "reason",
            "leave_request",
            "status",
            "approval",
            "created_at",
        ]
        read_only_fields = ["id", "requesting_staff", "status", "created_at"]

    def get_class_section_label(self, obj: SubstituteRequest) -> str:
        cls = obj.timetable_session.timetable_version.class_section
        return f"{cls.course.code} {cls.name}"

    def validate(self, attrs):
        session = attrs.get("timetable_session")
        proposed = attrs.get("proposed_substitute")
        if session:
            if session.timetable_version.status != TimetableStatus.PUBLISHED:
                raise serializers.ValidationError(
                    {"timetable_session": "Substitute requests can only reference a PUBLISHED timetable session."}
                )
            if session.is_break:
                raise serializers.ValidationError({"timetable_session": "Cannot request substitute for a break period."})
            if proposed and session.staff_id == proposed.id:
                raise serializers.ValidationError(
                    {"proposed_substitute": "Proposed substitute must be a different staff member."}
                )
        return attrs


class SubstituteReviewSerializer(serializers.Serializer):
    decision = serializers.ChoiceField(choices=["APPROVED", "REJECTED"])
    remarks = serializers.CharField(required=False, allow_blank=True, default="")
