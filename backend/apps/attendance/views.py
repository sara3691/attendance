from django.db.models import Q
from django.shortcuts import get_object_or_404
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from apps.accounts.models import RoleChoices
from apps.accounts.permissions import (
    IsDepartmentAdminOrAbove,
    IsTeachingStaffOrAbove,
    get_scoped_department_ids,
    get_scoped_university_ids,
    get_user_roles,
)
from apps.attendance.models import AttendanceSession
from apps.attendance.serializers import (
    AttendanceSessionSerializer,
    CancelAttendanceSessionSerializer,
    CorrectAttendanceSerializer,
    OpenAttendanceSessionSerializer,
    SubmitAttendanceSerializer,
)
from apps.attendance.services import (
    cancel_attendance_session,
    correct_attendance_records,
    open_attendance_session,
    submit_attendance_session,
)
from apps.timetable.models import TimetableSession


class AttendanceSessionViewSet(viewsets.ReadOnlyModelViewSet):
    serializer_class = AttendanceSessionSerializer
    permission_classes = [IsTeachingStaffOrAbove]

    def get_queryset(self):
        qs = (
            AttendanceSession.objects.select_related(
                "class_section__course__department",
                "subject",
                "scheduled_staff__user",
                "marked_by_staff__user",
            )
            .prefetch_related(
                "records__student_enrollment__student",
                "records__correction_logs__corrected_by",
            )
            .all()
        )
        user = self.request.user
        roles = get_user_roles(user)
        if roles == {RoleChoices.TEACHING_STAFF}:
            return qs.filter(
                Q(scheduled_staff__user=user)
                | Q(marked_by_staff__user=user)
                | Q(class_section__staff_assignments__staff__user=user, class_section__staff_assignments__is_active=True)
                | Q(timetable_session__substitute_approvals__approved_substitute__user=user)
            ).distinct()
        univ_ids = get_scoped_university_ids(user)
        if univ_ids is not None:
            qs = qs.filter(class_section__course__department__university_id__in=univ_ids)
        dept_ids = get_scoped_department_ids(user)
        if dept_ids is not None:
            qs = qs.filter(class_section__course__department_id__in=dept_ids)
        return qs

    @action(detail=False, methods=["post"], url_path="open")
    def open_session(self, request):
        serializer = OpenAttendanceSessionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        tt_session = get_object_or_404(
            TimetableSession.objects.select_related(
                "timetable_version__class_section__course__department",
                "subject",
                "staff",
            ),
            id=serializer.validated_data["timetable_session"],
        )
        session = open_attendance_session(
            timetable_session=tt_session,
            user=request.user,
            academic_date=serializer.validated_data.get("academic_date"),
        )
        return Response(AttendanceSessionSerializer(session).data, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path="submit")
    def submit(self, request, pk=None):
        session = self.get_object()
        serializer = SubmitAttendanceSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        updated = submit_attendance_session(
            session=session,
            records=serializer.validated_data["records"],
            user=request.user,
            lock_immediately=serializer.validated_data["lock_immediately"],
            request=request,
        )
        return Response(AttendanceSessionSerializer(updated).data, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path="correct", permission_classes=[IsDepartmentAdminOrAbove])
    def correct(self, request, pk=None):
        session = self.get_object()
        dept_ids = get_scoped_department_ids(request.user)
        if dept_ids is not None and session.class_section.course.department_id not in dept_ids:
            raise PermissionDenied("Cannot correct attendance for another department.")
        serializer = CorrectAttendanceSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        updated = correct_attendance_records(
            session=session,
            corrections=serializer.validated_data["corrections"],
            reason=serializer.validated_data["reason"],
            actor=request.user,
            request=request,
        )
        return Response(AttendanceSessionSerializer(updated).data, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path="cancel", permission_classes=[IsDepartmentAdminOrAbove])
    def cancel(self, request, pk=None):
        session = self.get_object()
        dept_ids = get_scoped_department_ids(request.user)
        if dept_ids is not None and session.class_section.course.department_id not in dept_ids:
            raise PermissionDenied("Cannot cancel sessions for another department.")
        serializer = CancelAttendanceSessionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        updated = cancel_attendance_session(
            session=session,
            reason=serializer.validated_data["cancellation_reason"],
            actor=request.user,
            request=request,
        )
        return Response(AttendanceSessionSerializer(updated).data, status=status.HTTP_200_OK)
