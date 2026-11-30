from rest_framework import serializers

from apps.internal_assessment.models import (
    AssessmentTest,
    FinalizedResult,
    InternalAssessmentCycle,
    StudentTestMark,
    TestMarkStatus,
)


class AssessmentTestSerializer(serializers.ModelSerializer):
    class Meta:
        model = AssessmentTest
        fields = ["id", "test_number", "name", "max_marks", "conducted_date"]


class StudentTestMarkSerializer(serializers.ModelSerializer):
    registration_number = serializers.CharField(
        source="student_enrollment.student.registration_number", read_only=True
    )
    full_name = serializers.CharField(
        source="student_enrollment.student.full_name", read_only=True
    )

    class Meta:
        model = StudentTestMark
        fields = [
            "id",
            "assessment_test",
            "student_enrollment",
            "registration_number",
            "full_name",
            "obtained_marks",
            "status",
            "updated_at",
        ]


class FinalizedResultSerializer(serializers.ModelSerializer):
    registration_number = serializers.CharField(
        source="student_enrollment.student.registration_number", read_only=True
    )
    full_name = serializers.CharField(
        source="student_enrollment.student.full_name", read_only=True
    )

    class Meta:
        model = FinalizedResult
        fields = [
            "id",
            "student_enrollment",
            "registration_number",
            "full_name",
            "rule_version",
            "attendance_percentage",
            "attendance_internal_marks",
            "test1_percentage",
            "test2_percentage",
            "best_of_two_percentage",
            "selected_test_number",
            "assessment_internal_marks",
            "total_internal_marks",
            "calculation_snapshot",
            "finalized_at",
        ]


class InternalAssessmentCycleSerializer(serializers.ModelSerializer):
    class_section_label = serializers.SerializerMethodField()
    subject_code = serializers.CharField(source="subject.code", read_only=True)
    subject_name = serializers.CharField(source="subject.name", read_only=True)
    tests = AssessmentTestSerializer(many=True, read_only=True)

    class Meta:
        model = InternalAssessmentCycle
        fields = [
            "id",
            "academic_year",
            "semester",
            "class_section",
            "class_section_label",
            "subject",
            "subject_code",
            "subject_name",
            "rule_version",
            "name",
            "status",
            "tests",
            "created_at",
        ]

    def get_class_section_label(self, obj: InternalAssessmentCycle) -> str:
        return f"{obj.class_section.course.code} {obj.class_section.name}"


class CreateCycleSerializer(serializers.Serializer):
    class_section = serializers.UUIDField()
    subject = serializers.UUIDField()
    rule_version = serializers.UUIDField()
    name = serializers.CharField(max_length=128)
    test1_name = serializers.CharField(max_length=100, required=False)
    test1_max_marks = serializers.DecimalField(max_digits=7, decimal_places=2, required=False)
    test2_name = serializers.CharField(max_length=100, required=False)
    test2_max_marks = serializers.DecimalField(max_digits=7, decimal_places=2, required=False)


class MarkEntryInputSerializer(serializers.Serializer):
    assessment_test = serializers.UUIDField()
    student_enrollment = serializers.UUIDField()
    status = serializers.ChoiceField(choices=TestMarkStatus.choices)
    obtained_marks = serializers.DecimalField(
        max_digits=7, decimal_places=2, required=False, allow_null=True
    )


class SaveMarksSerializer(serializers.Serializer):
    entries = MarkEntryInputSerializer(many=True)


class CorrectMarkSerializer(serializers.Serializer):
    assessment_test = serializers.UUIDField()
    student_enrollment = serializers.UUIDField()
    new_status = serializers.ChoiceField(choices=TestMarkStatus.choices)
    new_marks = serializers.DecimalField(
        max_digits=7, decimal_places=2, required=False, allow_null=True
    )
    reason = serializers.CharField(min_length=3)


class RecalculateCycleSerializer(serializers.Serializer):
    rule_version = serializers.UUIDField()
    reason = serializers.CharField(min_length=3)
