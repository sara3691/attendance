from pathlib import Path

from django.http import FileResponse
from django.shortcuts import get_object_or_404
from rest_framework import generics, status
from rest_framework.exceptions import NotFound, PermissionDenied
from rest_framework.parsers import MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.academics.models import ClassSection
from apps.accounts.permissions import (
    IsDepartmentAdminOrAbove,
    get_scoped_department_ids,
    get_scoped_university_ids,
)
from apps.imports.models import ExcelImportJob
from apps.imports.serializers import (
    CommitImportSerializer,
    ExcelImportJobSerializer,
    ExcelUploadSerializer,
    InspectSheetSerializer,
    PreviewImportSerializer,
)
from apps.imports.services import (
    commit_excel_import_job,
    create_excel_import_job,
    inspect_job_sheet,
    preview_excel_import_job,
)


def _get_authorized_job(user, job_id) -> ExcelImportJob:
    job = get_object_or_404(ExcelImportJob, id=job_id)
    univ_ids = get_scoped_university_ids(user)
    if univ_ids is not None and job.university_id not in univ_ids:
        raise PermissionDenied("You do not have access to this import job.")
    dept_ids = get_scoped_department_ids(user)
    if dept_ids is not None and job.department_id not in dept_ids:
        raise PermissionDenied("You do not have access to another department's import job.")
    return job


class StudentExcelUploadView(APIView):
    permission_classes = [IsDepartmentAdminOrAbove]
    parser_classes = [MultiPartParser]

    def post(self, request):
        serializer = ExcelUploadSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        class_section = get_object_or_404(
            ClassSection.objects.select_related("course__department__university", "semester__academic_year"),
            id=serializer.validated_data["class_section"],
        )
        dept_ids = get_scoped_department_ids(request.user)
        if dept_ids is not None and class_section.course.department_id not in dept_ids:
            raise PermissionDenied("Cannot upload students for another department's class.")

        job = create_excel_import_job(
            uploaded_file=serializer.validated_data["file"],
            class_section=class_section,
            user=request.user,
            request=request,
        )
        return Response(ExcelImportJobSerializer(job).data, status=status.HTTP_201_CREATED)


class StudentExcelInspectSheetView(APIView):
    permission_classes = [IsDepartmentAdminOrAbove]

    def post(self, request, job_id):
        job = _get_authorized_job(request.user, job_id)
        serializer = InspectSheetSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        job = inspect_job_sheet(job=job, sheet_name=serializer.validated_data["selected_sheet"])
        return Response(ExcelImportJobSerializer(job).data, status=status.HTTP_200_OK)


class StudentExcelPreviewView(APIView):
    permission_classes = [IsDepartmentAdminOrAbove]

    def post(self, request, job_id):
        job = _get_authorized_job(request.user, job_id)
        serializer = PreviewImportSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        result = preview_excel_import_job(
            job=job,
            selected_sheet=serializer.validated_data["selected_sheet"],
            column_mapping=serializer.validated_data["column_mapping"],
            duplicate_policy=serializer.validated_data["duplicate_policy"],
        )
        return Response(result, status=status.HTTP_200_OK)


class StudentExcelCommitView(APIView):
    permission_classes = [IsDepartmentAdminOrAbove]

    def post(self, request, job_id):
        job = _get_authorized_job(request.user, job_id)
        serializer = CommitImportSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        job = commit_excel_import_job(
            job=job,
            skip_invalid_rows=serializer.validated_data["skip_invalid_rows"],
            actor=request.user,
            request=request,
        )
        return Response(ExcelImportJobSerializer(job).data, status=status.HTTP_200_OK)


class StudentExcelErrorReportView(APIView):
    permission_classes = [IsDepartmentAdminOrAbove]

    def get(self, request, job_id):
        job = _get_authorized_job(request.user, job_id)
        if not job.error_report_path or not Path(job.error_report_path).exists():
            raise NotFound("No error report exists for this import job.")
        response = FileResponse(
            open(job.error_report_path, "rb"),
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        response["Content-Disposition"] = f'attachment; filename="import_errors_{job.id}.xlsx"'
        return response


class StudentExcelHistoryView(generics.ListAPIView):
    permission_classes = [IsDepartmentAdminOrAbove]
    serializer_class = ExcelImportJobSerializer

    def get_queryset(self):
        qs = ExcelImportJob.objects.select_related(
            "uploaded_by", "department", "class_section"
        ).all()
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None:
            qs = qs.filter(university_id__in=univ_ids)
        dept_ids = get_scoped_department_ids(self.request.user)
        if dept_ids is not None:
            qs = qs.filter(department_id__in=dept_ids)
        return qs
