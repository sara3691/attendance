from rest_framework import permissions, viewsets
from rest_framework.exceptions import PermissionDenied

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
from apps.subjects.models import StaffSubjectAssignment, Subject
from apps.subjects.serializers import StaffSubjectAssignmentSerializer, SubjectSerializer


class SubjectViewSet(viewsets.ModelViewSet):
    serializer_class = SubjectSerializer

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        return [IsDepartmentAdminOrAbove()]

    def get_queryset(self):
        qs = Subject.objects.select_related("department", "course", "academic_year", "semester").all()
        user = self.request.user
        roles = get_user_roles(user)
        if roles == {RoleChoices.TEACHING_STAFF}:
            return qs.filter(
                staff_assignments__staff__user=user,
                staff_assignments__is_active=True,
                staff_assignments__is_deleted=False,
            ).distinct()
        univ_ids = get_scoped_university_ids(user)
        if univ_ids is not None:
            qs = qs.filter(department__university_id__in=univ_ids)
        dept_ids = get_scoped_department_ids(user)
        if dept_ids is not None:
            qs = qs.filter(department_id__in=dept_ids)
        semester_param = self.request.query_params.get("semester")
        if semester_param:
            qs = qs.filter(semester_id=semester_param)
        course_param = self.request.query_params.get("course")
        if course_param:
            qs = qs.filter(course_id=course_param)
        return qs

    def perform_create(self, serializer):
        dept = serializer.validated_data["department"]
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None and dept.university_id not in univ_ids:
            raise PermissionDenied("Cannot create subject in another university.")
        dept_ids = get_scoped_department_ids(self.request.user)
        if dept_ids is not None and dept.id not in dept_ids:
            raise PermissionDenied("Cannot create subject in another department.")
        obj = serializer.save()
        record_audit_log(
            actor=self.request.user,
            action=AuditAction.CREATE,
            entity_type="Subject",
            entity_id=obj.id,
            after_state={"code": obj.code, "name": obj.name},
            request=self.request,
        )

    def perform_destroy(self, instance):
        instance.soft_delete(user=self.request.user)


class StaffSubjectAssignmentViewSet(viewsets.ModelViewSet):
    serializer_class = StaffSubjectAssignmentSerializer

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [IsTeachingStaffOrAbove()]
        return [IsDepartmentAdminOrAbove()]

    def get_queryset(self):
        qs = StaffSubjectAssignment.objects.select_related(
            "staff__user", "class_section__course__department", "class_section__semester", "subject"
        ).all()
        user = self.request.user
        roles = get_user_roles(user)
        if roles == {RoleChoices.TEACHING_STAFF}:
            return qs.filter(staff__user=user, is_active=True)
        univ_ids = get_scoped_university_ids(user)
        if univ_ids is not None:
            qs = qs.filter(class_section__course__department__university_id__in=univ_ids)
        dept_ids = get_scoped_department_ids(user)
        if dept_ids is not None:
            qs = qs.filter(class_section__course__department_id__in=dept_ids)
        class_param = self.request.query_params.get("class_section")
        if class_param:
            qs = qs.filter(class_section_id=class_param)
        return qs

    def perform_create(self, serializer):
        cls = serializer.validated_data["class_section"]
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None and cls.course.department.university_id not in univ_ids:
            raise PermissionDenied("Cannot assign staff to a class in another university.")
        dept_ids = get_scoped_department_ids(self.request.user)
        if dept_ids is not None and cls.course.department_id not in dept_ids:
            raise PermissionDenied("Cannot assign staff to a class in another department.")
        obj = serializer.save(assigned_by=self.request.user)
        record_audit_log(
            actor=self.request.user,
            action=AuditAction.CREATE,
            entity_type="StaffSubjectAssignment",
            entity_id=obj.id,
            after_state={
                "staff_id": str(obj.staff_id),
                "class_section_id": str(obj.class_section_id),
                "subject_id": str(obj.subject_id),
            },
            request=self.request,
        )

    def perform_destroy(self, instance):
        instance.soft_delete(user=self.request.user)
