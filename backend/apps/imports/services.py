import hashlib
import uuid
from datetime import date, datetime
from pathlib import Path
from typing import Any

import openpyxl
from django.conf import settings
from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.validators import validate_email
from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.academics.models import ClassSection
from apps.audit.models import AuditAction
from apps.audit.services import record_audit_log
from apps.imports.models import DuplicatePolicy, ExcelImportJob, ImportStatus
from apps.students.models import EnrollmentStatus, Student, StudentEnrollment

MAX_EXCEL_UPLOAD_BYTES = 10 * 1024 * 1024  # 10 MB
ALLOWED_EXTENSIONS = {".xlsx"}
SYSTEM_FIELDS = {
    "registration_number",
    "full_name",
    "roll_number",
    "email",
    "phone",
    "date_of_birth",
    "guardian_name",
}
REQUIRED_SYSTEM_FIELDS = {"registration_number", "full_name"}


def sanitize_excel_cell(value: Any) -> str:
    """Prevent spreadsheet formula injection when writing exported error reports."""
    text = "" if value is None else str(value)
    if text and text[0] in ("=", "+", "-", "@", "\t", "\r"):
        return f"'{text}"
    return text


def _get_imports_dir() -> Path:
    base = Path(settings.PRIVATE_MEDIA_ROOT) / "imports"
    base.mkdir(parents=True, exist_ok=True)
    return base


def _validate_and_store_xlsx(uploaded_file) -> tuple[Path, int, str]:
    filename = getattr(uploaded_file, "name", "")
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise ValidationError({"file": "Only .xlsx Excel workbooks are permitted."})

    size = getattr(uploaded_file, "size", 0)
    if size <= 0 or size > MAX_EXCEL_UPLOAD_BYTES:
        raise ValidationError({"file": "File size must be between 1 byte and 10 MB."})

    raw_bytes = uploaded_file.read()
    # Verify ZIP/XLSX magic signature (PK\x03\x04)
    if not raw_bytes.startswith(b"PK\x03\x04"):
        raise ValidationError({"file": "Invalid .xlsx file signature."})

    sha256_hash = hashlib.sha256(raw_bytes).hexdigest()
    target_path = _get_imports_dir() / f"{uuid.uuid4().hex}.xlsx"
    target_path.write_bytes(raw_bytes)
    return target_path, len(raw_bytes), sha256_hash


def _read_workbook_sheets_and_headers(file_path: Path, sheet_name: str | None = None) -> tuple[list[str], str, list[str]]:
    try:
        wb = openpyxl.load_workbook(file_path, read_only=True, data_only=True)
    except Exception as exc:
        raise ValidationError({"file": "Unable to parse Excel workbook structure."}) from exc

    try:
        sheets = list(wb.sheetnames)
        if not sheets:
            raise ValidationError({"file": "Workbook contains no worksheets."})

        chosen = sheet_name if sheet_name else sheets[0]
        if chosen not in sheets:
            raise ValidationError({"selected_sheet": f"Worksheet '{chosen}' not found in workbook."})

        ws = wb[chosen]
        headers: list[str] = []
        for row in ws.iter_rows(min_row=1, max_row=1, values_only=True):
            headers = [str(cell).strip() if cell is not None else "" for cell in row]
            break
        # Trim trailing empty headers
        while headers and headers[-1] == "":
            headers.pop()
        if not any(headers):
            raise ValidationError({"selected_sheet": "Selected worksheet has an empty header row."})
        return sheets, chosen, headers
    finally:
        wb.close()


def create_excel_import_job(*, uploaded_file, class_section: ClassSection, user, request=None) -> ExcelImportJob:
    stored_path, size_bytes, sha256_hash = _validate_and_store_xlsx(uploaded_file)
    try:
        sheets, selected_sheet, headers = _read_workbook_sheets_and_headers(stored_path)
    except Exception:
        stored_path.unlink(missing_ok=True)
        raise

    job = ExcelImportJob.objects.create(
        uploaded_by=user,
        university=class_section.course.department.university,
        department=class_section.course.department,
        academic_year=class_section.semester.academic_year,
        semester=class_section.semester,
        course=class_section.course,
        class_section=class_section,
        original_filename=Path(uploaded_file.name).name[:255],
        stored_path=str(stored_path),
        file_size_bytes=size_bytes,
        file_sha256=sha256_hash,
        available_sheets=sheets,
        selected_sheet=selected_sheet,
        detected_headers=headers,
        status=ImportStatus.UPLOADED,
    )
    record_audit_log(
        actor=user,
        action=AuditAction.IMPORT,
        entity_type="ExcelImportJob",
        entity_id=job.id,
        after_state={"stage": "UPLOADED", "filename": job.original_filename},
        request=request,
    )
    return job


def inspect_job_sheet(*, job: ExcelImportJob, sheet_name: str) -> ExcelImportJob:
    sheets, selected_sheet, headers = _read_workbook_sheets_and_headers(
        Path(job.stored_path), sheet_name=sheet_name
    )
    job.available_sheets = sheets
    job.selected_sheet = selected_sheet
    job.detected_headers = headers
    job.save(update_fields=["available_sheets", "selected_sheet", "detected_headers", "updated_at"])
    return job


def _parse_dob(raw_val: Any) -> tuple[date | None, str | None]:
    if raw_val is None or str(raw_val).strip() == "":
        return None, None
    if isinstance(raw_val, datetime):
        return raw_val.date(), None
    if isinstance(raw_val, date):
        return raw_val, None
    text = str(raw_val).strip()
    for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y"):
        try:
            return datetime.strptime(text, fmt).date(), None
        except ValueError:
            continue
    return None, f"Invalid date_of_birth '{text}' (expected YYYY-MM-DD, DD-MM-YYYY, or DD/MM/YYYY)."


def _evaluate_workbook_rows(
    *,
    job: ExcelImportJob,
    selected_sheet: str,
    column_mapping: dict[str, str],
) -> tuple[list[dict], list[dict], dict[str, int]]:
    """
    column_mapping maps system_field -> excel_header_name.
    Returns (preview_rows, error_rows, summary_counts).
    """
    missing_required_mappings = [
        f for f in REQUIRED_SYSTEM_FIELDS if not column_mapping.get(f)
    ]
    if missing_required_mappings:
        raise ValidationError(
            {"column_mapping": f"Required system fields must be mapped: {', '.join(sorted(missing_required_mappings))}"}
        )

    unknown_fields = [f for f in column_mapping.keys() if f not in SYSTEM_FIELDS]
    if unknown_fields:
        raise ValidationError(
            {"column_mapping": f"Unsupported target fields: {', '.join(unknown_fields)}"}
        )

    wb = openpyxl.load_workbook(Path(job.stored_path), read_only=True, data_only=True)
    try:
        if selected_sheet not in wb.sheetnames:
            raise ValidationError({"selected_sheet": f"Worksheet '{selected_sheet}' not found."})
        ws = wb[selected_sheet]

        raw_rows = ws.iter_rows(values_only=True)
        try:
            header_row = next(raw_rows)
        except StopIteration:
            raise ValidationError({"selected_sheet": "Worksheet is empty."})

        header_index = {
            str(col).strip(): idx
            for idx, col in enumerate(header_row)
            if col is not None and str(col).strip() != ""
        }

        for sys_field, excel_col in column_mapping.items():
            if excel_col and excel_col not in header_index:
                raise ValidationError(
                    {"column_mapping": f"Mapped column '{excel_col}' (for {sys_field}) not found in sheet '{selected_sheet}'."}
                )

        existing_reg_nos = set(
            Student.objects.filter(university_id=job.university_id).values_list(
                "registration_number", flat=True
            )
        )
        seen_in_file: set[str] = set()
        preview_rows: list[dict] = []
        error_rows: list[dict] = []

        total_rows = 0
        duplicate_rows = 0
        failed_rows = 0
        valid_rows = 0

        for excel_row_num, row_values in enumerate(raw_rows, start=2):
            # Skip completely blank trailing rows
            if not any(cell is not None and str(cell).strip() != "" for cell in row_values):
                continue

            total_rows += 1
            mapped: dict[str, Any] = {}
            for sys_field, excel_col in column_mapping.items():
                if not excel_col:
                    continue
                idx = header_index[excel_col]
                val = row_values[idx] if idx < len(row_values) else None
                mapped[sys_field] = val

            row_errs: list[str] = []
            reg_raw = mapped.get("registration_number")
            reg_no = str(reg_raw).strip().upper() if reg_raw is not None else ""
            full_name_raw = mapped.get("full_name")
            full_name = str(full_name_raw).strip() if full_name_raw is not None else ""

            if not reg_no:
                row_errs.append("Missing required registration_number.")
            elif len(reg_no) > 64:
                row_errs.append("registration_number exceeds 64 characters.")

            if not full_name:
                row_errs.append("Missing required full_name.")
            elif len(full_name) > 150:
                row_errs.append("full_name exceeds 150 characters.")

            email_raw = mapped.get("email")
            email = str(email_raw).strip() if email_raw is not None else ""
            if email:
                try:
                    validate_email(email)
                except DjangoValidationError:
                    row_errs.append(f"Invalid email '{email}'.")

            dob, dob_err = _parse_dob(mapped.get("date_of_birth"))
            if dob_err:
                row_errs.append(dob_err)

            phone_raw = mapped.get("phone")
            phone = str(phone_raw).strip() if phone_raw is not None else ""
            if len(phone) > 32:
                row_errs.append("phone exceeds 32 characters.")

            roll_raw = mapped.get("roll_number")
            roll_number = str(roll_raw).strip() if roll_raw is not None else ""

            guardian_raw = mapped.get("guardian_name")
            guardian_name = str(guardian_raw).strip() if guardian_raw is not None else ""

            is_duplicate = False
            if reg_no:
                if reg_no in seen_in_file:
                    is_duplicate = True
                    row_errs.append(f"Duplicate registration_number '{reg_no}' within Excel file.")
                elif reg_no in existing_reg_nos:
                    is_duplicate = True
                    row_errs.append(f"Student '{reg_no}' already exists in this university.")
                seen_in_file.add(reg_no)

            row_status = "VALID"
            if is_duplicate and len(row_errs) == 1:
                row_status = "DUPLICATE"
                duplicate_rows += 1
            elif row_errs:
                row_status = "ERROR"
                failed_rows += 1
                if is_duplicate:
                    duplicate_rows += 1
            else:
                valid_rows += 1

            record = {
                "row_number": excel_row_num,
                "status": row_status,
                "registration_number": reg_no,
                "full_name": full_name,
                "roll_number": roll_number,
                "email": email,
                "phone": phone,
                "date_of_birth": dob.isoformat() if dob else None,
                "guardian_name": guardian_name,
                "errors": row_errs,
            }
            preview_rows.append(record)
            if row_errs:
                error_rows.append(record)

        summary = {
            "total_rows": total_rows,
            "valid_rows": valid_rows,
            "duplicate_rows": duplicate_rows,
            "failed_rows": failed_rows,
        }
        return preview_rows, error_rows, summary
    finally:
        wb.close()


def _write_error_report_xlsx(*, job: ExcelImportJob, error_rows: list[dict]) -> Path:
    report_path = _get_imports_dir() / f"errors_{job.id}.xlsx"
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Import Errors"
    ws.append(["Excel Row", "Status", "Registration Number", "Full Name", "Errors"])
    for err in error_rows:
        ws.append(
            [
                err["row_number"],
                err["status"],
                sanitize_excel_cell(err["registration_number"]),
                sanitize_excel_cell(err["full_name"]),
                sanitize_excel_cell("; ".join(err["errors"])),
            ]
        )
    wb.save(report_path)
    wb.close()
    return report_path


def preview_excel_import_job(
    *,
    job: ExcelImportJob,
    selected_sheet: str,
    column_mapping: dict[str, str],
    duplicate_policy: str,
) -> dict:
    preview_rows, error_rows, summary = _evaluate_workbook_rows(
        job=job,
        selected_sheet=selected_sheet,
        column_mapping=column_mapping,
    )

    error_report_path = ""
    if error_rows:
        error_report_path = str(_write_error_report_xlsx(job=job, error_rows=error_rows))

    job.selected_sheet = selected_sheet
    job.column_mapping = column_mapping
    job.duplicate_policy = duplicate_policy
    job.total_rows = summary["total_rows"]
    job.duplicate_rows = summary["duplicate_rows"]
    job.failed_rows = summary["failed_rows"]
    job.row_errors = error_rows
    job.error_report_path = error_report_path
    job.status = ImportStatus.PREVIEWED
    job.save(
        update_fields=[
            "selected_sheet",
            "column_mapping",
            "duplicate_policy",
            "total_rows",
            "duplicate_rows",
            "failed_rows",
            "row_errors",
            "error_report_path",
            "status",
            "updated_at",
        ]
    )

    return {
        "job_id": str(job.id),
        "status": job.status,
        "summary": summary,
        "preview_rows": preview_rows[:100],
        "row_errors": error_rows,
        "has_error_report": bool(error_report_path),
    }


def commit_excel_import_job(
    *,
    job: ExcelImportJob,
    skip_invalid_rows: bool = False,
    actor=None,
    request=None,
) -> ExcelImportJob:
    if job.status == ImportStatus.COMPLETED:
        raise ValidationError("This import job has already been committed.")
    if not job.column_mapping:
        raise ValidationError("Preview with column mapping must be run before committing.")

    preview_rows, error_rows, summary = _evaluate_workbook_rows(
        job=job,
        selected_sheet=job.selected_sheet,
        column_mapping=job.column_mapping,
    )

    if summary["total_rows"] == 0:
        raise ValidationError("Workbook has no data rows to import.")

    if job.duplicate_policy == DuplicatePolicy.FAIL_ON_DUPLICATE and summary["duplicate_rows"] > 0:
        raise ValidationError(
            f"Import blocked: {summary['duplicate_rows']} duplicate registration number(s) found under FAIL_ON_DUPLICATE policy."
        )

    if summary["failed_rows"] > 0 and not skip_invalid_rows:
        raise ValidationError(
            f"Import blocked: {summary['failed_rows']} invalid row(s) detected. Download the error report and fix them, or explicitly enable skip_invalid_rows."
        )

    inserted = 0
    skipped = 0
    try:
        with transaction.atomic():
            for row in preview_rows:
                if row["status"] == "DUPLICATE":
                    skipped += 1
                    continue
                if row["status"] == "ERROR":
                    skipped += 1
                    continue

                dob = date.fromisoformat(row["date_of_birth"]) if row["date_of_birth"] else None
                student = Student.objects.create(
                    university=job.university,
                    department=job.department,
                    registration_number=row["registration_number"],
                    full_name=row["full_name"],
                    date_of_birth=dob,
                    email=row["email"],
                    phone=row["phone"],
                    guardian_name=row["guardian_name"],
                )
                StudentEnrollment.objects.create(
                    student=student,
                    academic_year=job.academic_year,
                    semester=job.semester,
                    course=job.course,
                    class_section=job.class_section,
                    roll_number=row["roll_number"],
                    status=EnrollmentStatus.ACTIVE,
                )
                inserted += 1
    except Exception:
        job.status = ImportStatus.FAILED
        job.save(update_fields=["status", "updated_at"])
        raise

    job.total_rows = summary["total_rows"]
    job.inserted_rows = inserted
    job.skipped_rows = skipped
    job.duplicate_rows = summary["duplicate_rows"]
    job.failed_rows = summary["failed_rows"]
    job.row_errors = error_rows
    job.status = ImportStatus.COMPLETED
    job.completed_at = timezone.now()
    job.save()

    record_audit_log(
        actor=actor,
        action=AuditAction.IMPORT,
        entity_type="ExcelImportJob",
        entity_id=job.id,
        after_state={
            "stage": "COMPLETED",
            "total_rows": job.total_rows,
            "inserted_rows": inserted,
            "skipped_rows": skipped,
            "duplicate_rows": job.duplicate_rows,
            "failed_rows": job.failed_rows,
        },
        request=request,
    )
    return job
