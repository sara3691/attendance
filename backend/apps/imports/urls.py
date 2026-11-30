from django.urls import path

from apps.imports.views import (
    StudentExcelCommitView,
    StudentExcelErrorReportView,
    StudentExcelHistoryView,
    StudentExcelInspectSheetView,
    StudentExcelPreviewView,
    StudentExcelUploadView,
)

urlpatterns = [
    path("students/upload/", StudentExcelUploadView.as_view(), name="import-students-upload"),
    path("students/<uuid:job_id>/inspect-sheet/", StudentExcelInspectSheetView.as_view(), name="import-students-inspect"),
    path("students/<uuid:job_id>/preview/", StudentExcelPreviewView.as_view(), name="import-students-preview"),
    path("students/<uuid:job_id>/commit/", StudentExcelCommitView.as_view(), name="import-students-commit"),
    path("students/<uuid:job_id>/error-report/", StudentExcelErrorReportView.as_view(), name="import-students-error-report"),
    path("students/history/", StudentExcelHistoryView.as_view(), name="import-students-history"),
]
