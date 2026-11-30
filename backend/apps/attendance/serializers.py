from rest_framework import serializers

from apps.attendance.models import (
    AttendanceCorrectionLog,
    AttendanceSession,
    AttendanceStatus,
    StudentAttendance,
)


class AttendanceCorrectionLogSerializer(serializers.ModelSerializer):
    corrected_by_name = serializers.CharField(source="corrected_by.full_name", read_only=True)

    class Meta:
        model = AttendanceCorrectionLog
        fields = ["id", "previous_status", "new_status", "reason", "corrected_by_name", "corrected_at"]


class StudentAttendanceSerializer(serializers.ModelSerializer):
    registration_number = serializers.CharField(
        source="student_enrollment.student.registration_number", read_only=True
    )
    full_name = serializers.CharField(
        source="student_enrollment.student.full_name", read_only=True
    )
    roll_number = serializers.CharField(source="student_enrollment.roll_number", read_only=True)
    correction_logs = AttendanceCorrectionLogSerializer(many=True, read_only=True)

    class Meta:
        model = StudentAttendance
        fields = [
            "id",
            "student_enrollment",
            "registration_number",
            "full_name",
            "roll_number",
            "status",
            "remarks",
            "marked_at",
            "correction_logs",
        ]


class AttendanceSessionSerializer(serializers.ModelSerializer):
    subject_code = serializers.CharField(source="subject.code", read_only=True)
    subject_name = serializers.CharField(source="subject.name", read_only=True)
    class_section_label = serializers.SerializerMethodField()
    scheduled_staff_name = serializers.CharField(
        source="scheduled_staff.user.full_name", read_only=True
    )
    marked_by_name = serializers.CharField(
        source="marked_by_staff.user.full_name", read_only=True, default=None
    )
    records = StudentAttendanceSerializer(many=True, read_only=True)

    class Meta:
        model = AttendanceSession
        fields = [
            "id",
            "timetable_session",
            "timetable_version",
            "class_section",
            "class_section_label",
            "subject",
            "subject_code",
            "subject_name",
            "scheduled_staff",
            "scheduled_staff_name",
            "marked_by_staff",
            "marked_by_name",
            "academic_date",
            "period_number",
            "start_time",
            "end_time",
            "status",
            "cancellation_reason",
            "submitted_at",
            "locked_at",
            "records",
        ]

    def get_class_section_label(self, obj: AttendanceSession) -> str:
        return f"{obj.class_section.course.code} {obj.class_section.name}"


class OpenAttendanceSessionSerializer(serializers.Serializer):
    timetable_session = serializers.UUIDField()
    academic_date = serializers.DateField(required=False)


class AttendanceRecordInputSerializer(serializers.Serializer):
    student_enrollment = serializers.UUIDField()
    status = serializers.ChoiceField(choices=AttendanceStatus.choices)
    remarks = serializers.CharField(required=False, allow_blank=True, default="")


class SubmitAttendanceSerializer(serializers.Serializer):
    records = AttendanceRecordInputSerializer(many=True)
    lock_immediately = serializers.BooleanField(default=True)


class CorrectAttendanceSerializer(serializers.Serializer):
    reason = serializers.CharField(min_length=3)
    corrections = AttendanceRecordInputSerializer(many=True)


class CancelAttendanceSessionSerializer(serializers.Serializer):
    cancellation_reason = serializers.CharField(min_length=3)
