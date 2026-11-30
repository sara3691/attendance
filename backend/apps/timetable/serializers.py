from rest_framework import serializers

from apps.timetable.models import (
    PeriodTemplate,
    SaturdayOverride,
    SaturdayOverrideMode,
    TimetableConfiguration,
    TimetableSession,
    TimetableStatus,
    TimetableVersion,
)
from apps.timetable.services import validate_timetable_session_conflicts


class TimetableConfigurationSerializer(serializers.ModelSerializer):
    class Meta:
        model = TimetableConfiguration
        fields = ["id", "university", "regular_weekdays", "created_at", "updated_at"]
        read_only_fields = ["id", "created_at", "updated_at"]

    def validate_regular_weekdays(self, value):
        if not isinstance(value, list) or not value:
            raise serializers.ValidationError("regular_weekdays must be a non-empty list of weekday numbers (0-6).")
        if any(not isinstance(d, int) or d < 0 or d > 6 for d in value):
            raise serializers.ValidationError("Weekday values must be integers between 0 (Mon) and 6 (Sun).")
        return sorted(set(value))


class PeriodTemplateSerializer(serializers.ModelSerializer):
    class Meta:
        model = PeriodTemplate
        fields = [
            "id",
            "university",
            "name",
            "period_number",
            "start_time",
            "end_time",
            "is_break",
            "is_active",
        ]
        read_only_fields = ["id"]

    def validate(self, attrs):
        start = attrs.get("start_time", getattr(self.instance, "start_time", None))
        end = attrs.get("end_time", getattr(self.instance, "end_time", None))
        if start and end and end <= start:
            raise serializers.ValidationError({"end_time": "End time must be after start time."})
        return attrs


class TimetableSessionSerializer(serializers.ModelSerializer):
    subject_code = serializers.CharField(source="subject.code", read_only=True)
    subject_name = serializers.CharField(source="subject.name", read_only=True)
    staff_name = serializers.CharField(source="staff.user.full_name", read_only=True)
    staff_employee_code = serializers.CharField(source="staff.employee_code", read_only=True)
    class_section_id = serializers.UUIDField(source="timetable_version.class_section_id", read_only=True)
    class_section_label = serializers.SerializerMethodField()

    class Meta:
        model = TimetableSession
        fields = [
            "id",
            "timetable_version",
            "class_section_id",
            "class_section_label",
            "day_of_week",
            "period_number",
            "start_time",
            "end_time",
            "subject",
            "subject_code",
            "subject_name",
            "staff",
            "staff_name",
            "staff_employee_code",
            "room_code",
            "is_break",
        ]
        read_only_fields = ["id"]

    def get_class_section_label(self, obj: TimetableSession) -> str:
        cls = obj.timetable_version.class_section
        return f"{cls.course.code} {cls.name} ({cls.semester.name})"

    def validate(self, attrs):
        version = attrs.get("timetable_version", getattr(self.instance, "timetable_version", None))
        if version and version.status != TimetableStatus.DRAFT:
            raise serializers.ValidationError(
                "Cannot modify sessions on a PUBLISHED or ARCHIVED timetable version. Clone to a new draft first."
            )
        day = attrs.get("day_of_week", getattr(self.instance, "day_of_week", None))
        period = attrs.get("period_number", getattr(self.instance, "period_number", None))
        start = attrs.get("start_time", getattr(self.instance, "start_time", None))
        end = attrs.get("end_time", getattr(self.instance, "end_time", None))
        subject = attrs.get("subject", getattr(self.instance, "subject", None))
        staff = attrs.get("staff", getattr(self.instance, "staff", None))
        room_code = attrs.get("room_code", getattr(self.instance, "room_code", ""))
        is_break = attrs.get("is_break", getattr(self.instance, "is_break", False))

        validate_timetable_session_conflicts(
            version=version,
            day_of_week=day,
            period_number=period,
            start_time=start,
            end_time=end,
            subject=subject,
            staff=staff,
            room_code=room_code,
            is_break=is_break,
            exclude_session_id=self.instance.id if self.instance else None,
        )
        return attrs


class TimetableVersionSerializer(serializers.ModelSerializer):
    class_section_label = serializers.SerializerMethodField()
    sessions = TimetableSessionSerializer(many=True, read_only=True)

    class Meta:
        model = TimetableVersion
        fields = [
            "id",
            "class_section",
            "class_section_label",
            "version_number",
            "status",
            "is_saturday_custom",
            "effective_from",
            "effective_to",
            "published_at",
            "notes",
            "sessions",
            "created_at",
        ]
        read_only_fields = [
            "id",
            "version_number",
            "status",
            "effective_to",
            "published_at",
            "created_at",
        ]

    def get_class_section_label(self, obj: TimetableVersion) -> str:
        return f"{obj.class_section.course.code} {obj.class_section.name} ({obj.class_section.semester.name})"


class TimetableVersionCreateSerializer(serializers.Serializer):
    class_section = serializers.UUIDField()
    is_saturday_custom = serializers.BooleanField(default=False)
    notes = serializers.CharField(required=False, allow_blank=True, default="")


class SaturdayOverrideSerializer(serializers.ModelSerializer):
    class Meta:
        model = SaturdayOverride
        fields = [
            "id",
            "university",
            "academic_date",
            "class_section",
            "mode",
            "follow_weekday",
            "custom_timetable_version",
            "reason",
            "created_at",
        ]
        read_only_fields = ["id", "created_at"]

    def validate(self, attrs):
        academic_date = attrs.get("academic_date", getattr(self.instance, "academic_date", None))
        mode = attrs.get("mode", getattr(self.instance, "mode", None))
        follow_weekday = attrs.get("follow_weekday", getattr(self.instance, "follow_weekday", None))
        custom_ver = attrs.get("custom_timetable_version", getattr(self.instance, "custom_timetable_version", None))

        if mode in (SaturdayOverrideMode.FOLLOW_WEEKDAY, SaturdayOverrideMode.CUSTOM_VERSION):
            if academic_date and academic_date.weekday() != 5:
                raise serializers.ValidationError({"academic_date": "Selected date must be a Saturday."})
        if mode == SaturdayOverrideMode.FOLLOW_WEEKDAY and follow_weekday is None:
            raise serializers.ValidationError({"follow_weekday": "follow_weekday (0-4) is required for FOLLOW_WEEKDAY mode."})
        if mode == SaturdayOverrideMode.CUSTOM_VERSION:
            if not custom_ver or custom_ver.status != TimetableStatus.PUBLISHED:
                raise serializers.ValidationError(
                    {"custom_timetable_version": "A PUBLISHED custom timetable version is required."}
                )
        return attrs
