from rest_framework import serializers

from apps.academics.models import AcademicYear, ClassSection, Course, Semester


class CourseSerializer(serializers.ModelSerializer):
    department_name = serializers.CharField(source="department.name", read_only=True)

    class Meta:
        model = Course
        fields = [
            "id",
            "department",
            "department_name",
            "name",
            "code",
            "duration_years",
            "is_active",
            "created_at",
        ]
        read_only_fields = ["id", "created_at"]

    def validate_code(self, value: str) -> str:
        return value.strip().upper()


class AcademicYearSerializer(serializers.ModelSerializer):
    class Meta:
        model = AcademicYear
        fields = [
            "id",
            "university",
            "name",
            "start_date",
            "end_date",
            "is_current",
            "is_active",
            "created_at",
        ]
        read_only_fields = ["id", "created_at"]

    def validate(self, attrs):
        start = attrs.get("start_date", getattr(self.instance, "start_date", None))
        end = attrs.get("end_date", getattr(self.instance, "end_date", None))
        if start and end and end <= start:
            raise serializers.ValidationError({"end_date": "End date must be after start date."})
        return attrs


class SemesterSerializer(serializers.ModelSerializer):
    academic_year_name = serializers.CharField(source="academic_year.name", read_only=True)

    class Meta:
        model = Semester
        fields = [
            "id",
            "academic_year",
            "academic_year_name",
            "name",
            "number",
            "start_date",
            "end_date",
            "is_current",
            "is_active",
            "created_at",
        ]
        read_only_fields = ["id", "created_at"]

    def validate(self, attrs):
        ay = attrs.get("academic_year", getattr(self.instance, "academic_year", None))
        start = attrs.get("start_date", getattr(self.instance, "start_date", None))
        end = attrs.get("end_date", getattr(self.instance, "end_date", None))
        if start and end and end <= start:
            raise serializers.ValidationError({"end_date": "End date must be after start date."})
        if ay and start and end:
            if start < ay.start_date or end > ay.end_date:
                raise serializers.ValidationError(
                    "Semester dates must fall within the parent Academic Year boundaries."
                )
        return attrs


class ClassSectionSerializer(serializers.ModelSerializer):
    course_name = serializers.CharField(source="course.name", read_only=True)
    course_code = serializers.CharField(source="course.code", read_only=True)
    department_id = serializers.UUIDField(source="course.department_id", read_only=True)
    semester_name = serializers.CharField(source="semester.name", read_only=True)
    academic_year_id = serializers.UUIDField(source="semester.academic_year_id", read_only=True)

    class Meta:
        model = ClassSection
        fields = [
            "id",
            "course",
            "course_name",
            "course_code",
            "department_id",
            "semester",
            "semester_name",
            "academic_year_id",
            "name",
            "room_code",
            "is_active",
            "created_at",
        ]
        read_only_fields = ["id", "created_at"]

    def validate(self, attrs):
        course = attrs.get("course", getattr(self.instance, "course", None))
        semester = attrs.get("semester", getattr(self.instance, "semester", None))
        if course and semester:
            if course.department.university_id != semester.academic_year.university_id:
                raise serializers.ValidationError(
                    "Course and Semester must belong to the same University."
                )
        return attrs
