from django.db import transaction
from rest_framework import permissions, viewsets
from rest_framework.exceptions import PermissionDenied

from apps.academics.models import AcademicYear, ClassSection, Course, Semester
from apps.academics.serializers import (
    AcademicYearSerializer,
    ClassSectionSerializer,
    CourseSerializer,
    SemesterSerializer,
)
from apps.accounts.permissions import (
    IsDepartmentAdminOrAbove,
    IsTeachingStaffOrAbove,
    IsUniversityAdmin,
    get_scoped_department_ids,
    get_scoped_university_ids,
)
from apps.audit.models import AuditAction
from apps.audit.services import record_audit_log


class CourseViewSet(viewsets.ModelViewSet):
    serializer_class = CourseSerializer

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        return [IsDepartmentAdminOrAbove()]

    def get_queryset(self):
        qs = Course.objects.select_related("department").all()
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None:
            qs = qs.filter(department__university_id__in=univ_ids)
        dept_ids = get_scoped_department_ids(self.request.user)
        if dept_ids is not None:
            qs = qs.filter(department_id__in=dept_ids)
        dept_param = self.request.query_params.get("department")
        if dept_param:
            qs = qs.filter(department_id=dept_param)
        return qs

    def perform_create(self, serializer):
        dept = serializer.validated_data["department"]
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None and dept.university_id not in univ_ids:
            raise PermissionDenied("Cannot create course outside your assigned university.")
        dept_ids = get_scoped_department_ids(self.request.user)
        if dept_ids is not None and dept.id not in dept_ids:
            raise PermissionDenied("Cannot create course outside your assigned department.")
        obj = serializer.save()
        record_audit_log(
            actor=self.request.user,
            action=AuditAction.CREATE,
            entity_type="Course",
            entity_id=obj.id,
            after_state={"code": obj.code, "name": obj.name},
            request=self.request,
        )

    def perform_destroy(self, instance):
        instance.soft_delete(user=self.request.user)


class AcademicYearViewSet(viewsets.ModelViewSet):
    serializer_class = AcademicYearSerializer

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        return [IsUniversityAdmin()]

    def get_queryset(self):
        qs = AcademicYear.objects.select_related("university").all()
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None:
            qs = qs.filter(university_id__in=univ_ids)
        return qs

    @transaction.atomic
    def perform_create(self, serializer):
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None and serializer.validated_data["university"].id not in univ_ids:
            raise PermissionDenied("Cannot create academic year outside your assigned university.")
        if serializer.validated_data.get("is_current"):
            AcademicYear.objects.filter(
                university=serializer.validated_data["university"], is_current=True
            ).update(is_current=False)
        obj = serializer.save()
        record_audit_log(
            actor=self.request.user,
            action=AuditAction.CREATE,
            entity_type="AcademicYear",
            entity_id=obj.id,
            after_state={"name": obj.name},
            request=self.request,
        )

    @transaction.atomic
    def perform_update(self, serializer):
        if serializer.validated_data.get("is_current"):
            AcademicYear.objects.filter(
                university=serializer.instance.university, is_current=True
            ).exclude(id=serializer.instance.id).update(is_current=False)
        serializer.save()

    def perform_destroy(self, instance):
        instance.soft_delete(user=self.request.user)


class SemesterViewSet(viewsets.ModelViewSet):
    serializer_class = SemesterSerializer

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        return [IsUniversityAdmin()]

    def get_queryset(self):
        qs = Semester.objects.select_related("academic_year").all()
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None:
            qs = qs.filter(academic_year__university_id__in=univ_ids)
        ay_param = self.request.query_params.get("academic_year")
        if ay_param:
            qs = qs.filter(academic_year_id=ay_param)
        return qs

    def perform_create(self, serializer):
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None and serializer.validated_data["academic_year"].university_id not in univ_ids:
            raise PermissionDenied("Cannot create semester outside your assigned university.")
        serializer.save()

    def perform_destroy(self, instance):
        instance.soft_delete(user=self.request.user)


class ClassSectionViewSet(viewsets.ModelViewSet):
    serializer_class = ClassSectionSerializer

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        return [IsDepartmentAdminOrAbove()]

    def get_queryset(self):
        qs = ClassSection.objects.select_related("course", "course__department", "semester").all()
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None:
            qs = qs.filter(course__department__university_id__in=univ_ids)
        dept_ids = get_scoped_department_ids(self.request.user)
        if dept_ids is not None:
            qs = qs.filter(course__department_id__in=dept_ids)
        semester_param = self.request.query_params.get("semester")
        if semester_param:
            qs = qs.filter(semester_id=semester_param)
        course_param = self.request.query_params.get("course")
        if course_param:
            qs = qs.filter(course_id=course_param)
        return qs

    def perform_create(self, serializer):
        course = serializer.validated_data["course"]
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None and course.department.university_id not in univ_ids:
            raise PermissionDenied("Cannot create class outside your assigned university.")
        dept_ids = get_scoped_department_ids(self.request.user)
        if dept_ids is not None and course.department_id not in dept_ids:
            raise PermissionDenied("Cannot create class outside your assigned department.")
        obj = serializer.save()
        record_audit_log(
            actor=self.request.user,
            action=AuditAction.CREATE,
            entity_type="ClassSection",
            entity_id=obj.id,
            after_state={"name": obj.name, "course": course.code},
            request=self.request,
        )

    def perform_destroy(self, instance):
        instance.soft_delete(user=self.request.user)
