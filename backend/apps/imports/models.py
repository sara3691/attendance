from django.conf import settings
from django.db import models

from apps.academics.models import AcademicYear, ClassSection, Course, Semester
from apps.departments.models import Department
from apps.university.models import University
from common.models import TimeStampedModel


class ImportStatus(models.TextChoices):
    UPLOADED = "UPLOADED", "Uploaded"
    PREVIEWED = "PREVIEWED", "Previewed"
    COMPLETED = "COMPLETED", "Completed"
    FAILED = "FAILED", "Failed"


class DuplicatePolicy(models.TextChoices):
    FAIL_ON_DUPLICATE = "FAIL_ON_DUPLICATE", "Fail on Duplicate"
    SKIP_DUPLICATES = "SKIP_DUPLICATES", "Skip Duplicates"


class ExcelImportJob(TimeStampedModel):
    uploaded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="excel_import_jobs"
    )
    university = models.ForeignKey(University, on_delete=models.PROTECT, related_name="import_jobs")
    department = models.ForeignKey(Department, on_delete=models.PROTECT, related_name="import_jobs")
    academic_year = models.ForeignKey(AcademicYear, on_delete=models.PROTECT, related_name="import_jobs")
    semester = models.ForeignKey(Semester, on_delete=models.PROTECT, related_name="import_jobs")
    course = models.ForeignKey(Course, on_delete=models.PROTECT, related_name="import_jobs")
    class_section = models.ForeignKey(ClassSection, on_delete=models.PROTECT, related_name="import_jobs")

    original_filename = models.CharField(max_length=255)
    stored_path = models.CharField(max_length=500)
    file_size_bytes = models.PositiveBigIntegerField()
    file_sha256 = models.CharField(max_length=64)

    available_sheets = models.JSONField(default=list)
    selected_sheet = models.CharField(max_length=128, blank=True, default="")
    detected_headers = models.JSONField(default=list)
    column_mapping = models.JSONField(default=dict)
    duplicate_policy = models.CharField(
        max_length=32, choices=DuplicatePolicy.choices, default=DuplicatePolicy.FAIL_ON_DUPLICATE
    )

    status = models.CharField(
        max_length=20, choices=ImportStatus.choices, default=ImportStatus.UPLOADED, db_index=True
    )
    total_rows = models.PositiveIntegerField(default=0)
    inserted_rows = models.PositiveIntegerField(default=0)
    skipped_rows = models.PositiveIntegerField(default=0)
    duplicate_rows = models.PositiveIntegerField(default=0)
    failed_rows = models.PositiveIntegerField(default=0)
    row_errors = models.JSONField(default=list)
    error_report_path = models.CharField(max_length=500, blank=True, default="")
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "imports_excel_import_job"
        ordering = ["-created_at"]

    def __str__(self) -> str:
        return f"{self.original_filename} ({self.status})"
