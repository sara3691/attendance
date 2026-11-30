from rest_framework import serializers

from apps.subjects.models import StaffSubjectAssignment, Subject


class SubjectSerializer(serializers.ModelSerializer):
    department_name = serializers.CharField(source="department.name", read_only=True)
    course_code = serializers.CharField(source="course.code", read_only=True)
    semester_name = serializers.CharField(source="semester.name", read_only=True)

    class Meta:
        model = Subject
        fields = [
            "id",
            "department",
            "department_name",
            "course",
            "course_code",
            "academic_year",
            "semester",
            "semester_name",
            "code",
            "name",
            "subject_type",
            "max_internal_marks",
            "is_active",
            "created_at",
        ]
        read_only_fields = ["id", "created_at"]

    def validate_code(self, value: str) -> str:
        return value.strip().upper()

    def validate(self, attrs):
        dept = attrs.get("department", getattr(self.instance, "department", None))
        course = attrs.get("course", getattr(self.instance, "course", None))
        ay = attrs.get("academic_year", getattr(self.instance, "academic_year", None))
        sem = attrs.get("semester", getattr(self.instance, "semester", None))
        if dept and course and course.department_id != dept.id:
            raise serializers.ValidationError({"course": "Course must belong to the selected department."})
        if ay and sem and sem.academic_year_id != ay.id:
            raise serializers.ValidationError({"semester": "Semester must belong to the selected academic year."})
        if dept and ay and dept.university_id != ay.university_id:
            raise serializers.ValidationError("Department and Academic Year must belong to the same university.")
        return attrs


class StaffSubjectAssignmentSerializer(serializers.ModelSerializer):
    staff_name = serializers.CharField(source="staff.user.full_name", read_only=True)
    staff_employee_code = serializers.CharField(source="staff.employee_code", read_only=True)
    class_section_label = serializers.SerializerMethodField()
    subject_code = serializers.CharField(source="subject.code", read_only=True)
    subject_name = serializers.CharField(source="subject.name", read_only=True)

    class Meta:
        model = StaffSubjectAssignment
        fields = [
            "id",
            "staff",
            "staff_name",
            "staff_employee_code",
            "class_section",
            "class_section_label",
            "subject",
            "subject_code",
            "subject_name",
            "is_primary",
            "is_active",
            "created_at",
        ]
        read_only_fields = ["id", "created_at"]

    def get_class_section_label(self, obj: StaffSubjectAssignment) -> str:
        return f"{obj.class_section.course.code} {obj.class_section.name} ({obj.class_section.semester.name})"

    def validate(self, attrs):
        staff = attrs.get("staff", getattr(self.instance, "staff", None))
        cls = attrs.get("class_section", getattr(self.instance, "class_section", None))
        subject = attrs.get("subject", getattr(self.instance, "subject", None))
        if cls and subject:
            if subject.course_id != cls.course_id or subject.semester_id != cls.semester_id:
                raise serializers.ValidationError(
                    {"subject": "Subject must match the class section's course and semester."}
                )
        if staff and cls:
            if staff.university_id != cls.course.department.university_id:
                raise serializers.ValidationError(
                    {"staff": "Staff member must belong to the same university as the class."}
                )
        return attrs
