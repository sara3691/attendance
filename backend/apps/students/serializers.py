from rest_framework import serializers

from apps.students.models import Student, StudentEnrollment


class StudentEnrollmentSerializer(serializers.ModelSerializer):
    student_registration_number = serializers.CharField(
        source="student.registration_number", read_only=True
    )
    student_full_name = serializers.CharField(source="student.full_name", read_only=True)
    academic_year_name = serializers.CharField(source="academic_year.name", read_only=True)
    semester_name = serializers.CharField(source="semester.name", read_only=True)
    course_code = serializers.CharField(source="course.code", read_only=True)
    class_section_name = serializers.CharField(source="class_section.name", read_only=True)

    class Meta:
        model = StudentEnrollment
        fields = [
            "id",
            "student",
            "student_registration_number",
            "student_full_name",
            "academic_year",
            "academic_year_name",
            "semester",
            "semester_name",
            "course",
            "course_code",
            "class_section",
            "class_section_name",
            "roll_number",
            "status",
            "enrolled_at",
        ]
        read_only_fields = ["id", "enrolled_at"]


class StudentSerializer(serializers.ModelSerializer):
    department_name = serializers.CharField(source="department.name", read_only=True)
    enrollments = StudentEnrollmentSerializer(many=True, read_only=True)

    class Meta:
        model = Student
        fields = [
            "id",
            "university",
            "department",
            "department_name",
            "registration_number",
            "full_name",
            "date_of_birth",
            "email",
            "phone",
            "guardian_name",
            "metadata",
            "is_active",
            "enrollments",
            "created_at",
        ]
        read_only_fields = ["id", "university", "created_at"]


class StudentCreateWithEnrollmentSerializer(serializers.Serializer):
    department = serializers.UUIDField()
    registration_number = serializers.CharField(max_length=64)
    full_name = serializers.CharField(max_length=150)
    class_section = serializers.UUIDField()
    date_of_birth = serializers.DateField(required=False, allow_null=True)
    email = serializers.EmailField(required=False, allow_blank=True, default="")
    phone = serializers.CharField(max_length=32, required=False, allow_blank=True, default="")
    guardian_name = serializers.CharField(max_length=150, required=False, allow_blank=True, default="")
    roll_number = serializers.CharField(max_length=32, required=False, allow_blank=True, default="")


class StudentPromoteSerializer(serializers.Serializer):
    source_enrollment_ids = serializers.ListField(
        child=serializers.UUIDField(), allow_empty=False
    )
    target_class_section = serializers.UUIDField()
