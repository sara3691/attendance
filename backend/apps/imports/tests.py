import io
from datetime import date

import openpyxl
import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient

from apps.academics.models import AcademicYear, ClassSection, Course, Semester
from apps.accounts.models import RoleChoices
from apps.accounts.services import create_user_with_role
from apps.departments.models import Department
from apps.imports.models import DuplicatePolicy, ExcelImportJob, ImportStatus
from apps.imports.services import sanitize_excel_cell
from apps.students.models import Student, StudentEnrollment
from apps.students.services import create_student_with_enrollment
from apps.university.models import University


def build_xlsx_bytes(sheets: dict[str, list[list]]) -> bytes:
    wb = openpyxl.Workbook()
    first = True
    for sheet_name, rows in sheets.items():
        if first:
            ws = wb.active
            ws.title = sheet_name
            first = False
        else:
            ws = wb.create_sheet(title=sheet_name)
        for row in rows:
            ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    wb.close()
    return buf.getvalue()


@pytest.mark.django_db
class TestPhase2ExcelStudentImport:
    def setup_method(self):
        self.client = APIClient()
        self.univ = University.objects.create(name="Global Tech University", code="GTU")
        self.dept_cs = Department.objects.create(university=self.univ, name="Computer Science", code="CSE")
        self.dept_ec = Department.objects.create(university=self.univ, name="Electronics", code="ECE")
        self.ay = AcademicYear.objects.create(
            university=self.univ,
            name="2026-2027",
            start_date=date(2026, 7, 1),
            end_date=date(2027, 5, 31),
        )
        self.sem = Semester.objects.create(
            academic_year=self.ay,
            name="Semester 1",
            number=1,
            start_date=date(2026, 7, 1),
            end_date=date(2026, 11, 30),
        )
        self.course_cs = Course.objects.create(department=self.dept_cs, name="B.Tech CSE", code="BTCSE")
        self.class_cs = ClassSection.objects.create(course=self.course_cs, semester=self.sem, name="A")
        self.course_ec = Course.objects.create(department=self.dept_ec, name="B.Tech ECE", code="BTECE")
        self.class_ec = ClassSection.objects.create(course=self.course_ec, semester=self.sem, name="A")

        self.cs_admin = create_user_with_role(
            email="csadmin@gtu.edu",
            username="csadmin",
            full_name="CS Admin",
            password="StrongPassword!123",
            role=RoleChoices.DEPARTMENT_ADMIN,
            university_id=self.univ.id,
            department_id=self.dept_cs.id,
        )

    def test_12_step_import_with_custom_sheet_and_column_mapping(self):
        self.client.force_authenticate(user=self.cs_admin)

        xlsx_bytes = build_xlsx_bytes(
            {
                "Readme": [["Ignore this sheet"]],
                "CS_Batch_2026": [
                    ["Roll", "Student Name", "Reg No", "Email ID", "DOB"],
                    ["01", "Ananya Rao", "GTU101", "ananya@gtu.edu", "2006-04-12"],
                    ["02", "Vikram Singh", "GTU102", "vikram@gtu.edu", "15/08/2006"],
                ],
            }
        )
        upload_file = SimpleUploadedFile(
            "students_2026.xlsx",
            xlsx_bytes,
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        # Step 1-3: Upload
        up_resp = self.client.post(
            reverse("import-students-upload"),
            {"file": upload_file, "class_section": str(self.class_cs.id)},
            format="multipart",
        )
        assert up_resp.status_code == status.HTTP_201_CREATED
        job_id = up_resp.json()["id"]
        assert up_resp.json()["available_sheets"] == ["Readme", "CS_Batch_2026"]

        # Switch worksheet
        ins_resp = self.client.post(
            reverse("import-students-inspect", args=[job_id]),
            {"selected_sheet": "CS_Batch_2026"},
            format="json",
        )
        assert ins_resp.status_code == status.HTTP_200_OK
        assert ins_resp.json()["detected_headers"] == ["Roll", "Student Name", "Reg No", "Email ID", "DOB"]

        # Step 4-9: Preview with custom non-standard column mapping
        prev_resp = self.client.post(
            reverse("import-students-preview", args=[job_id]),
            {
                "selected_sheet": "CS_Batch_2026",
                "duplicate_policy": DuplicatePolicy.FAIL_ON_DUPLICATE,
                "column_mapping": {
                    "registration_number": "Reg No",
                    "full_name": "Student Name",
                    "roll_number": "Roll",
                    "email": "Email ID",
                    "date_of_birth": "DOB",
                },
            },
            format="json",
        )
        assert prev_resp.status_code == status.HTTP_200_OK
        assert prev_resp.json()["summary"]["valid_rows"] == 2
        assert prev_resp.json()["summary"]["failed_rows"] == 0

        # Step 11-12: Commit atomically
        commit_resp = self.client.post(
            reverse("import-students-commit", args=[job_id]),
            {"skip_invalid_rows": False},
            format="json",
        )
        assert commit_resp.status_code == status.HTTP_200_OK
        assert commit_resp.json()["status"] == ImportStatus.COMPLETED
        assert commit_resp.json()["inserted_rows"] == 2
        assert Student.objects.count() == 2
        assert StudentEnrollment.objects.count() == 2

        # Import history present
        hist_resp = self.client.get(reverse("import-students-history"))
        assert hist_resp.status_code == status.HTTP_200_OK
        assert hist_resp.json()["count"] == 1

    def test_duplicate_and_invalid_rows_error_report_and_atomic_rollback(self):
        # Existing student in DB
        create_student_with_enrollment(
            department=self.dept_cs,
            registration_number="GTU100",
            full_name="Existing Student",
            class_section=self.class_cs,
        )

        self.client.force_authenticate(user=self.cs_admin)
        xlsx_bytes = build_xlsx_bytes(
            {
                "Students": [
                    ["Reg", "Name", "Email"],
                    ["GTU100", "Dup DB", "dup@gtu.edu"],
                    ["GTU200", "Valid New", "valid@gtu.edu"],
                    ["GTU200", "Dup In File", "dup2@gtu.edu"],
                    ["", "=CMD|bad_formula", "not-an-email"],
                ]
            }
        )
        up_resp = self.client.post(
            reverse("import-students-upload"),
            {
                "file": SimpleUploadedFile("bad_batch.xlsx", xlsx_bytes),
                "class_section": str(self.class_cs.id),
            },
            format="multipart",
        )
        job_id = up_resp.json()["id"]

        prev_resp = self.client.post(
            reverse("import-students-preview", args=[job_id]),
            {
                "selected_sheet": "Students",
                "duplicate_policy": DuplicatePolicy.FAIL_ON_DUPLICATE,
                "column_mapping": {
                    "registration_number": "Reg",
                    "full_name": "Name",
                    "email": "Email",
                },
            },
            format="json",
        )
        assert prev_resp.status_code == status.HTTP_200_OK
        summary = prev_resp.json()["summary"]
        assert summary["total_rows"] == 4
        assert summary["valid_rows"] == 1
        assert summary["duplicate_rows"] == 2
        assert summary["failed_rows"] == 1
        assert prev_resp.json()["has_error_report"] is True

        # Step 10: Download error report & verify formula sanitization
        err_resp = self.client.get(reverse("import-students-error-report", args=[job_id]))
        assert err_resp.status_code == status.HTTP_200_OK
        assert sanitize_excel_cell("=CMD|bad") == "'=CMD|bad"

        # Commit under FAIL_ON_DUPLICATE must fail with ZERO new students inserted
        fail_commit = self.client.post(
            reverse("import-students-commit", args=[job_id]),
            {"skip_invalid_rows": False},
            format="json",
        )
        assert fail_commit.status_code == status.HTTP_400_BAD_REQUEST
        assert Student.objects.count() == 1  # Only pre-existing GTU100

        # Switch to SKIP_DUPLICATES + explicit skip_invalid_rows=True
        self.client.post(
            reverse("import-students-preview", args=[job_id]),
            {
                "selected_sheet": "Students",
                "duplicate_policy": DuplicatePolicy.SKIP_DUPLICATES,
                "column_mapping": {
                    "registration_number": "Reg",
                    "full_name": "Name",
                    "email": "Email",
                },
            },
            format="json",
        )
        ok_commit = self.client.post(
            reverse("import-students-commit", args=[job_id]),
            {"skip_invalid_rows": True},
            format="json",
        )
        assert ok_commit.status_code == status.HTTP_200_OK
        assert ok_commit.json()["inserted_rows"] == 1
        assert ok_commit.json()["skipped_rows"] == 3
        assert Student.objects.count() == 2

    def test_malicious_non_xlsx_file_rejected(self):
        self.client.force_authenticate(user=self.cs_admin)
        fake_xlsx = SimpleUploadedFile("exploit.xlsx", b"MZ\x90\x00not_a_zip_xlsx")
        resp = self.client.post(
            reverse("import-students-upload"),
            {"file": fake_xlsx, "class_section": str(self.class_cs.id)},
            format="multipart",
        )
        assert resp.status_code == status.HTTP_400_BAD_REQUEST
        assert ExcelImportJob.objects.count() == 0

    def test_cross_department_import_rejected(self):
        self.client.force_authenticate(user=self.cs_admin)
        xlsx_bytes = build_xlsx_bytes({"Sheet1": [["Reg", "Name"], ["EC01", "Student"]]})
        resp = self.client.post(
            reverse("import-students-upload"),
            {
                "file": SimpleUploadedFile("ec.xlsx", xlsx_bytes),
                "class_section": str(self.class_ec.id),
            },
            format="multipart",
        )
        assert resp.status_code == status.HTTP_403_FORBIDDEN
