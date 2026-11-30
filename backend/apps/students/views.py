from django.db.models import Q
from django.shortcuts import get_object_or_404
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from apps.academics.models import ClassSection
from apps.accounts.models import RoleChoices
from apps.accounts.permissions import (
    IsDepartmentAdminOrAbove,
    IsTeachingStaffOrAbove,
    get_scoped_department_ids,
    get_scoped_university_ids,
    get_user_roles,
)
from apps.audit.models import AuditAction
from apps.audit.services import record_audit_log
from apps.departments.models import Department
from apps.students.models import Student, StudentEnrollment
from apps.students.serializers import (
    StudentCreateWithEnrollmentSerializer,
    StudentEnrollmentSerializer,
    StudentPromoteSerializer,
    StudentSerializer,
)
from apps.students.services import create_student_with_enrollment, promote_students


class StudentViewSet(viewsets.ModelViewSet):
    """Student Master & Enrollment API (staff read-only scoped to assigned classes; admins manage)."""

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        return [IsDepartmentAdminOrAbove()]

    def get_serializer_class(self):
        if self.action == "create":
            return StudentCreateWithEnrollmentSerializer
        return StudentSerializer

    def get_queryset(self):
        qs = (
            Student.objects.select_related("department", "university")
            .prefetch_related(
                "enrollments",
                "enrollments__academic_year",
                "enrollments__semester",
                "enrollments__course",
                "enrollments__class_section",
            )
            .all()
        )
        user = self.request.user
        roles = get_user_roles(user)
        if roles == {RoleChoices.TEACHING_STAFF}:
            qs = qs.filter(
                enrollments__class_section__staff_assignments__staff__user=user,
                enrollments__class_section__staff_assignments__is_active=True,
                enrollments__class_section__staff_assignments__is_deleted=False,
                enrollments__is_deleted=False,
            )
        else:
            univ_ids = get_scoped_university_ids(user)
            if univ_ids is not None:
                qs = qs.filter(university_id__in=univ_ids)
            dept_ids = get_scoped_department_ids(user)
            if dept_ids is not None:
                qs = qs.filter(department_id__in=dept_ids)

        dept_param = self.request.query_params.get("department")
        if dept_param:
            qs = qs.filter(department_id=dept_param)
        class_param = self.request.query_params.get("class_section")
        if class_param:
            qs = qs.filter(enrollments__class_section_id=class_param, enrollments__is_deleted=False)
        search = self.request.query_params.get("search")
        if search:
            qs = qs.filter(
                Q(registration_number__icontains=search.strip())
                | Q(full_name__icontains=search.strip())
            )
        return qs.distinct()

    def create(self, request, *args, **kwargs):
        serializer = StudentCreateWithEnrollmentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        department = get_object_or_404(Department, id=data["department"])
        class_section = get_object_or_404(ClassSection, id=data["class_section"])

        univ_ids = get_scoped_university_ids(request.user)
        if univ_ids is not None and department.university_id not in univ_ids:
            raise PermissionDenied("Cannot create students in another university.")

        dept_ids = get_scoped_department_ids(request.user)
        if dept_ids is not None and department.id not in dept_ids:
            raise PermissionDenied("Cannot create students in another department.")

        student, _ = create_student_with_enrollment(
            department=department,
            registration_number=data["registration_number"],
            full_name=data["full_name"],
            class_section=class_section,
            date_of_birth=data.get("date_of_birth"),
            email=data.get("email", ""),
            phone=data.get("phone", ""),
            guardian_name=data.get("guardian_name", ""),
            roll_number=data.get("roll_number", ""),
            actor=request.user,
            request=request,
        )
        return Response(StudentSerializer(student).data, status=status.HTTP_201_CREATED)

    def perform_destroy(self, instance):
        instance.soft_delete(user=self.request.user)
        record_audit_log(
            actor=self.request.user,
            action=AuditAction.DELETE,
            entity_type="Student",
            entity_id=instance.id,
            request=self.request,
        )

    @action(detail=True, methods=["get"], url_path="enrollments")
    def enrollments(self, request, pk=None):
        student = self.get_object()
        qs = student.enrollments.select_related(
            "academic_year", "semester", "course", "class_section"
        ).all()
        return Response(StudentEnrollmentSerializer(qs, many=True).data)

    @action(detail=False, methods=["post"], url_path="promote")
    def promote(self, request):
        serializer = StudentPromoteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        target_class = get_object_or_404(
            ClassSection, id=serializer.validated_data["target_class_section"]
        )
        dept_ids = get_scoped_department_ids(request.user)
        if dept_ids is not None and target_class.course.department_id not in dept_ids:
            raise PermissionDenied("Cannot promote students into another department.")

        created = promote_students(
            source_enrollment_ids=serializer.validated_data["source_enrollment_ids"],
            target_class_section=target_class,
            actor=request.user,
            request=request,
        )
        return Response(
            {
                "promoted_count": len(created),
                "enrollments": StudentEnrollmentSerializer(created, many=True).data,
            },
            status=status.HTTP_201_CREATED,
        )


class StudentEnrollmentViewSet(viewsets.ReadOnlyModelViewSet):
    permission_classes = [IsDepartmentAdminOrAbove]
    serializer_class = StudentEnrollmentSerializer

    def get_queryset(self):
        qs = StudentEnrollment.objects.select_related(
            "student", "academic_year", "semester", "course", "class_section"
        ).all()
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None:
            qs = qs.filter(student__university_id__in=univ_ids)
        dept_ids = get_scoped_department_ids(self.request.user)
        if dept_ids is not None:
            qs = qs.filter(student__department_id__in=dept_ids)
        class_param = self.request.query_params.get("class_section")
        if class_param:
            qs = qs.filter(class_section_id=class_param)
        status_param = self.request.query_params.get("status")
        if status_param:
            qs = qs.filter(status=status_param)
        return qs
