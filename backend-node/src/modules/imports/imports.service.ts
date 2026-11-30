import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import type { FastifyRequest } from "fastify";
import { env } from "../../config/env.js";
import { ValidationError } from "../../common/errors.js";
import { prisma } from "../../db/prisma.js";
import { AuditAction, recordAuditLog } from "../audit/audit.service.js";

export const MAX_EXCEL_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
const SYSTEM_FIELDS = new Set([
  "registration_number",
  "full_name",
  "roll_number",
  "email",
  "phone",
  "date_of_birth",
  "guardian_name",
]);
const REQUIRED_SYSTEM_FIELDS = ["registration_number", "full_name"];

export function sanitizeExcelCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  if (text && ["=", "+", "-", "@", "\t", "\r"].includes(text[0]!)) {
    return `'${text}`;
  }
  return text;
}

function getImportsDir(): string {
  const dir = path.join(env.privateMediaRoot, "imports");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function extractCellValue(cellValue: ExcelJS.CellValue): unknown {
  if (cellValue === null || cellValue === undefined) return null;
  if (cellValue instanceof Date) return cellValue;
  if (typeof cellValue === "object") {
    if ("result" in cellValue && cellValue.result !== undefined) return cellValue.result;
    if ("text" in cellValue && cellValue.text !== undefined) return cellValue.text;
    if ("richText" in cellValue && Array.isArray(cellValue.richText)) {
      return cellValue.richText.map((r) => r.text).join("");
    }
  }
  return cellValue;
}

function rowToValuesArray(row: ExcelJS.Row): unknown[] {
  const vals: unknown[] = [];
  const rawValues = row.values;
  if (Array.isArray(rawValues)) {
    // ExcelJS row.values is 1-indexed (index 0 is undefined)
    for (let i = 1; i < rawValues.length; i++) {
      vals.push(extractCellValue(rawValues[i] as ExcelJS.CellValue));
    }
  }
  return vals;
}

async function readWorkbookSheetsAndHeaders(filePath: string, sheetName?: string) {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.readFile(filePath);
  } catch {
    throw new ValidationError({ file: "Unable to parse Excel workbook structure." });
  }

  const sheets = wb.worksheets.map((ws) => ws.name);
  if (!sheets.length) {
    throw new ValidationError({ file: "Workbook contains no worksheets." });
  }
  const chosen = sheetName || sheets[0]!;
  const ws = wb.getWorksheet(chosen);
  if (!ws) {
    throw new ValidationError({ selected_sheet: `Worksheet '${chosen}' not found in workbook.` });
  }

  const headerRow = ws.getRow(1);
  const headers = rowToValuesArray(headerRow).map((c) =>
    c === null || c === undefined ? "" : String(c).trim()
  );
  while (headers.length && headers[headers.length - 1] === "") headers.pop();
  if (!headers.some(Boolean)) {
    throw new ValidationError({ selected_sheet: "Selected worksheet has an empty header row." });
  }
  return { sheets, chosen, headers, wb };
}

export async function createExcelImportJob(opts: {
  filename: string;
  buffer: Buffer;
  classSectionId: string;
  userId: string;
  request?: FastifyRequest;
}) {
  const ext = path.extname(opts.filename).toLowerCase();
  if (ext !== ".xlsx") {
    throw new ValidationError({ file: "Only .xlsx Excel workbooks are permitted." });
  }
  if (!opts.buffer.length || opts.buffer.length > MAX_EXCEL_UPLOAD_BYTES) {
    throw new ValidationError({ file: "File size must be between 1 byte and 10 MB." });
  }
  // Verify ZIP/XLSX magic signature (PK\x03\x04)
  if (
    opts.buffer.length < 4 ||
    opts.buffer[0] !== 0x50 ||
    opts.buffer[1] !== 0x4b ||
    opts.buffer[2] !== 0x03 ||
    opts.buffer[3] !== 0x04
  ) {
    throw new ValidationError({ file: "Invalid .xlsx file signature." });
  }

  const cls = await prisma.classSection.findUnique({
    where: { id: opts.classSectionId },
    include: { course: { include: { department: true } }, semester: true },
  });
  if (!cls) throw new ValidationError("Class section not found.");

  const sha256 = crypto.createHash("sha256").update(opts.buffer).digest("hex");
  const targetPath = path.join(getImportsDir(), `${crypto.randomUUID()}.xlsx`);
  fs.writeFileSync(targetPath, opts.buffer);

  let sheets: string[];
  let chosen: string;
  let headers: string[];
  try {
    const parsed = await readWorkbookSheetsAndHeaders(targetPath);
    sheets = parsed.sheets;
    chosen = parsed.chosen;
    headers = parsed.headers;
  } catch (err) {
    fs.rmSync(targetPath, { force: true });
    throw err;
  }

  const job = await prisma.excelImportJob.create({
    data: {
      uploaded_by_id: opts.userId,
      university_id: cls.course.department.university_id,
      department_id: cls.course.department_id,
      academic_year_id: cls.semester.academic_year_id,
      semester_id: cls.semester_id,
      course_id: cls.course_id,
      class_section_id: cls.id,
      original_filename: path.basename(opts.filename).slice(0, 255),
      stored_path: targetPath,
      file_size_bytes: opts.buffer.length,
      file_sha256: sha256,
      available_sheets: sheets,
      selected_sheet: chosen,
      detected_headers: headers,
      column_mapping: {},
      row_errors: [],
      status: "UPLOADED",
    },
    include: {
      uploaded_by: { select: { full_name: true } },
      class_section: { select: { name: true } },
      department: { select: { name: true } },
    },
  });

  await recordAuditLog({
    actorId: opts.userId,
    action: AuditAction.IMPORT,
    entityType: "ExcelImportJob",
    entityId: job.id,
    afterState: { stage: "UPLOADED", filename: job.original_filename },
    request: opts.request,
  });

  return job;
}

export async function inspectJobSheet(jobId: string, sheetName: string) {
  const job = await prisma.excelImportJob.findUnique({ where: { id: jobId } });
  if (!job) throw new ValidationError("Import job not found.");

  const parsed = await readWorkbookSheetsAndHeaders(job.stored_path, sheetName);
  return prisma.excelImportJob.update({
    where: { id: job.id },
    data: {
      available_sheets: parsed.sheets,
      selected_sheet: parsed.chosen,
      detected_headers: parsed.headers,
    },
    include: {
      uploaded_by: { select: { full_name: true } },
      class_section: { select: { name: true } },
      department: { select: { name: true } },
    },
  });
}

function parseDob(rawVal: unknown): { dob: string | null; err: string | null } {
  if (rawVal === null || rawVal === undefined || String(rawVal).trim() === "") {
    return { dob: null, err: null };
  }
  if (rawVal instanceof Date && !Number.isNaN(rawVal.getTime())) {
    const y = rawVal.getUTCFullYear();
    const m = String(rawVal.getUTCMonth() + 1).padStart(2, "0");
    const d = String(rawVal.getUTCDate()).padStart(2, "0");
    return { dob: `${y}-${m}-${d}`, err: null };
  }
  const text = String(rawVal).trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (iso) return { dob: text, err: null };
  const dmy = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(text);
  if (dmy) return { dob: `${dmy[3]}-${dmy[2]}-${dmy[1]}`, err: null };
  return {
    dob: null,
    err: `Invalid date_of_birth '${text}' (expected YYYY-MM-DD, DD-MM-YYYY, or DD/MM/YYYY).`,
  };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface PreviewRow {
  row_number: number;
  status: "VALID" | "DUPLICATE" | "ERROR";
  registration_number: string;
  full_name: string;
  roll_number: string;
  email: string;
  phone: string;
  date_of_birth: string | null;
  guardian_name: string;
  errors: string[];
}

async function evaluateWorkbookRows(opts: {
  universityId: string;
  storedPath: string;
  selectedSheet: string;
  columnMapping: Record<string, string>;
}) {
  const missingReq = REQUIRED_SYSTEM_FIELDS.filter((f) => !opts.columnMapping[f]);
  if (missingReq.length) {
    throw new ValidationError({
      column_mapping: `Required system fields must be mapped: ${missingReq.sort().join(", ")}`,
    });
  }
  const unknown = Object.keys(opts.columnMapping).filter((f) => !SYSTEM_FIELDS.has(f));
  if (unknown.length) {
    throw new ValidationError({
      column_mapping: `Unsupported target fields: ${unknown.join(", ")}`,
    });
  }

  const { wb, headers } = await readWorkbookSheetsAndHeaders(opts.storedPath, opts.selectedSheet);
  const ws = wb.getWorksheet(opts.selectedSheet)!;

  const headerIndex = new Map<string, number>();
  headers.forEach((h, idx) => {
    if (h) headerIndex.set(h, idx);
  });

  for (const [sysField, excelCol] of Object.entries(opts.columnMapping)) {
    if (excelCol && !headerIndex.has(excelCol)) {
      throw new ValidationError({
        column_mapping: `Mapped column '${excelCol}' (for ${sysField}) not found in sheet '${opts.selectedSheet}'.`,
      });
    }
  }

  const existingStudents = await prisma.student.findMany({
    where: { university_id: opts.universityId, is_deleted: false },
    select: { registration_number: true },
  });
  const existingRegNos = new Set(existingStudents.map((s) => s.registration_number));
  const seenInFile = new Set<string>();

  const previewRows: PreviewRow[] = [];
  const errorRows: PreviewRow[] = [];
  let totalRows = 0;
  let duplicateRows = 0;
  let failedRows = 0;
  let validRows = 0;

  for (let rIdx = 2; rIdx <= ws.rowCount; rIdx++) {
    const row = ws.getRow(rIdx);
    const rowVals = rowToValuesArray(row);
    if (!rowVals.some((c) => c !== null && c !== undefined && String(c).trim() !== "")) {
      continue;
    }
    totalRows += 1;

    const mapped: Record<string, unknown> = {};
    for (const [sysField, excelCol] of Object.entries(opts.columnMapping)) {
      if (!excelCol) continue;
      const colIdx = headerIndex.get(excelCol)!;
      mapped[sysField] = colIdx < rowVals.length ? rowVals[colIdx] : null;
    }

    const rowErrs: string[] = [];
    const regNo =
      mapped.registration_number !== null && mapped.registration_number !== undefined
        ? String(mapped.registration_number).trim().toUpperCase()
        : "";
    const fullName =
      mapped.full_name !== null && mapped.full_name !== undefined
        ? String(mapped.full_name).trim()
        : "";

    if (!regNo) rowErrs.push("Missing required registration_number.");
    else if (regNo.length > 64) rowErrs.push("registration_number exceeds 64 characters.");

    if (!fullName) rowErrs.push("Missing required full_name.");
    else if (fullName.length > 150) rowErrs.push("full_name exceeds 150 characters.");

    const email =
      mapped.email !== null && mapped.email !== undefined ? String(mapped.email).trim() : "";
    if (email && !EMAIL_RE.test(email)) {
      rowErrs.push(`Invalid email '${email}'.`);
    }

    const { dob, err: dobErr } = parseDob(mapped.date_of_birth);
    if (dobErr) rowErrs.push(dobErr);

    const phone =
      mapped.phone !== null && mapped.phone !== undefined ? String(mapped.phone).trim() : "";
    if (phone.length > 32) rowErrs.push("phone exceeds 32 characters.");

    const rollNumber =
      mapped.roll_number !== null && mapped.roll_number !== undefined
        ? String(mapped.roll_number).trim()
        : "";
    const guardianName =
      mapped.guardian_name !== null && mapped.guardian_name !== undefined
        ? String(mapped.guardian_name).trim()
        : "";

    let isDuplicate = false;
    if (regNo) {
      if (seenInFile.has(regNo)) {
        isDuplicate = true;
        rowErrs.push(`Duplicate registration_number '${regNo}' within Excel file.`);
      } else if (existingRegNos.has(regNo)) {
        isDuplicate = true;
        rowErrs.push(`Student '${regNo}' already exists in this university.`);
      }
      seenInFile.add(regNo);
    }

    let rowStatus: PreviewRow["status"] = "VALID";
    if (isDuplicate && rowErrs.length === 1) {
      rowStatus = "DUPLICATE";
      duplicateRows += 1;
    } else if (rowErrs.length) {
      rowStatus = "ERROR";
      failedRows += 1;
      if (isDuplicate) duplicateRows += 1;
    } else {
      validRows += 1;
    }

    const rec: PreviewRow = {
      row_number: rIdx,
      status: rowStatus,
      registration_number: regNo,
      full_name: fullName,
      roll_number: rollNumber,
      email,
      phone,
      date_of_birth: dob,
      guardian_name: guardianName,
      errors: rowErrs,
    };
    previewRows.push(rec);
    if (rowErrs.length) errorRows.push(rec);
  }

  return {
    previewRows,
    errorRows,
    summary: {
      total_rows: totalRows,
      valid_rows: validRows,
      duplicate_rows: duplicateRows,
      failed_rows: failedRows,
    },
  };
}

async function writeErrorReportXlsx(jobId: string, errorRows: PreviewRow[]): Promise<string> {
  const reportPath = path.join(getImportsDir(), `errors_${jobId}.xlsx`);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Import Errors");
  ws.addRow(["Excel Row", "Status", "Registration Number", "Full Name", "Errors"]);
  for (const err of errorRows) {
    ws.addRow([
      err.row_number,
      err.status,
      sanitizeExcelCell(err.registration_number),
      sanitizeExcelCell(err.full_name),
      sanitizeExcelCell(err.errors.join("; ")),
    ]);
  }
  await wb.xlsx.writeFile(reportPath);
  return reportPath;
}

export async function previewExcelImportJob(opts: {
  jobId: string;
  selectedSheet: string;
  columnMapping: Record<string, string>;
  duplicatePolicy: string;
}) {
  const job = await prisma.excelImportJob.findUnique({ where: { id: opts.jobId } });
  if (!job) throw new ValidationError("Import job not found.");

  const { previewRows, errorRows, summary } = await evaluateWorkbookRows({
    universityId: job.university_id,
    storedPath: job.stored_path,
    selectedSheet: opts.selectedSheet,
    columnMapping: opts.columnMapping,
  });

  const errorReportPath = errorRows.length
    ? await writeErrorReportXlsx(job.id, errorRows)
    : "";

  await prisma.excelImportJob.update({
    where: { id: job.id },
    data: {
      selected_sheet: opts.selectedSheet,
      column_mapping: opts.columnMapping,
      duplicate_policy: opts.duplicatePolicy,
      total_rows: summary.total_rows,
      duplicate_rows: summary.duplicate_rows,
      failed_rows: summary.failed_rows,
      row_errors: errorRows as unknown as import("@prisma/client").Prisma.InputJsonValue,
      error_report_path: errorReportPath,
      status: "PREVIEWED",
    },
  });

  return {
    job_id: job.id,
    status: "PREVIEWED",
    summary,
    preview_rows: previewRows.slice(0, 100),
    row_errors: errorRows,
    has_error_report: Boolean(errorReportPath),
  };
}

export async function commitExcelImportJob(opts: {
  jobId: string;
  skipInvalidRows?: boolean;
  actorId: string;
  request?: FastifyRequest;
}) {
  const job = await prisma.excelImportJob.findUnique({ where: { id: opts.jobId } });
  if (!job) throw new ValidationError("Import job not found.");
  if (job.status === "COMPLETED") {
    throw new ValidationError("This import job has already been committed.");
  }
  const colMap =
    job.column_mapping && typeof job.column_mapping === "object"
      ? (job.column_mapping as Record<string, string>)
      : {};
  if (!Object.keys(colMap).length) {
    throw new ValidationError("Preview with column mapping must be run before committing.");
  }

  const { previewRows, errorRows, summary } = await evaluateWorkbookRows({
    universityId: job.university_id,
    storedPath: job.stored_path,
    selectedSheet: job.selected_sheet,
    columnMapping: colMap,
  });

  if (summary.total_rows === 0) {
    throw new ValidationError("Workbook has no data rows to import.");
  }
  if (job.duplicate_policy === "FAIL_ON_DUPLICATE" && summary.duplicate_rows > 0) {
    throw new ValidationError(
      `Import blocked: ${summary.duplicate_rows} duplicate registration number(s) found under FAIL_ON_DUPLICATE policy.`
    );
  }
  if (summary.failed_rows > 0 && !opts.skipInvalidRows) {
    throw new ValidationError(
      `Import blocked: ${summary.failed_rows} invalid row(s) detected. Download the error report and fix them, or explicitly enable skip_invalid_rows.`
    );
  }

  let inserted = 0;
  let skipped = 0;

  try {
    const validRowsToInsert = previewRows.filter((r) => r.status === "VALID");
    skipped = previewRows.length - validRowsToInsert.length;

    await prisma.$transaction(async (tx) => {
      if (validRowsToInsert.length) {
        const studentRecords = validRowsToInsert.map((row) => ({
          id: crypto.randomUUID(),
          university_id: job.university_id,
          department_id: job.department_id,
          registration_number: row.registration_number,
          full_name: row.full_name,
          date_of_birth: row.date_of_birth,
          email: row.email,
          phone: row.phone,
          guardian_name: row.guardian_name,
          metadata: {},
        }));

        await tx.student.createMany({ data: studentRecords });
        await tx.studentEnrollment.createMany({
          data: validRowsToInsert.map((row, idx) => ({
            student_id: studentRecords[idx]!.id,
            academic_year_id: job.academic_year_id,
            semester_id: job.semester_id,
            course_id: job.course_id,
            class_section_id: job.class_section_id,
            roll_number: row.roll_number,
            status: "ACTIVE",
          })),
        });
        inserted = studentRecords.length;
      }
    });
  } catch (err) {
    await prisma.excelImportJob.update({
      where: { id: job.id },
      data: { status: "FAILED" },
    });
    throw err;
  }

  const completed = await prisma.excelImportJob.update({
    where: { id: job.id },
    data: {
      total_rows: summary.total_rows,
      inserted_rows: inserted,
      skipped_rows: skipped,
      duplicate_rows: summary.duplicate_rows,
      failed_rows: summary.failed_rows,
      row_errors: errorRows as unknown as import("@prisma/client").Prisma.InputJsonValue,
      status: "COMPLETED",
      completed_at: new Date(),
    },
    include: {
      uploaded_by: { select: { full_name: true } },
      class_section: { select: { name: true } },
      department: { select: { name: true } },
    },
  });

  await recordAuditLog({
    actorId: opts.actorId,
    action: AuditAction.IMPORT,
    entityType: "ExcelImportJob",
    entityId: job.id,
    afterState: {
      stage: "COMPLETED",
      total_rows: completed.total_rows,
      inserted_rows: inserted,
      skipped_rows: skipped,
      duplicate_rows: completed.duplicate_rows,
      failed_rows: completed.failed_rows,
    },
    request: opts.request,
  });

  return completed;
}
