from rest_framework import serializers

from apps.holidays.models import Holiday, LeaveRequest


class LeaveRequestSerializer(serializers.ModelSerializer):
    staff_name = serializers.CharField(source="staff.user.full_name", read_only=True)
    staff_employee_code = serializers.CharField(source="staff.employee_code", read_only=True)

    class Meta:
        model = LeaveRequest
        fields = [
            "id",
            "staff",
            "staff_name",
            "staff_employee_code",
            "start_date",
            "end_date",
            "leave_type",
            "reason",
            "status",
            "reviewed_by",
            "reviewed_at",
            "review_remarks",
            "created_at",
        ]
        read_only_fields = ["id", "staff", "status", "reviewed_by", "reviewed_at", "review_remarks", "created_at"]

    def validate(self, attrs):
        start = attrs.get("start_date")
        end = attrs.get("end_date")
        if start and end and end < start:
            raise serializers.ValidationError({"end_date": "End date cannot be before start date."})
        return attrs


class LeaveReviewSerializer(serializers.Serializer):
    decision = serializers.ChoiceField(choices=["APPROVED", "REJECTED"])
    review_remarks = serializers.CharField(required=False, allow_blank=True, default="")


class HolidaySerializer(serializers.ModelSerializer):
    department_name = serializers.CharField(source="department.name", read_only=True)
    class_section_name = serializers.CharField(source="class_section.name", read_only=True)

    class Meta:
        model = Holiday
        fields = [
            "id",
            "university",
            "department",
            "department_name",
            "class_section",
            "class_section_name",
            "date",
            "holiday_type",
            "title",
            "description",
            "created_at",
        ]
        read_only_fields = ["id", "created_at"]

    def validate(self, attrs):
        univ = attrs.get("university", getattr(self.instance, "university", None))
        dept = attrs.get("department", getattr(self.instance, "department", None))
        cls = attrs.get("class_section", getattr(self.instance, "class_section", None))
        if dept and univ and dept.university_id != univ.id:
            raise serializers.ValidationError({"department": "Department must belong to the selected university."})
        if cls and dept and cls.course.department_id != dept.id:
            raise serializers.ValidationError({"class_section": "Class section must belong to the selected department."})
        return attrs
