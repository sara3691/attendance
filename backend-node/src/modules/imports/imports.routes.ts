import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { NotFoundError, PermissionDeniedError, ValidationError } from "../../common/errors.js";
import { buildPaginatedResponse, parsePagination } from "../../common/pagination.js";
import { prisma } from "../../db/prisma.js";
import {
  getScopedDepartmentIds,
  getScopedUniversityIds,
  requireDepartmentAdminOrAbove,
} from "../accounts/permissions.js";
import {
  commitExcelImportJob,
  createExcelImportJob,
  getImportsDir,
  inspectJobSheet,
  previewExcelImportJob,
} from "./imports.service.js";

const inspectSchema = z.object({ selected_sheet: z.string().min(1).max(128) });
const previewSchema = z.object({
  selected_sheet: z.string().min(1).max(128),
  column_mapping: z.record(z.string()),
  duplicate_policy: z
    .enum(["FAIL_ON_DUPLICATE", "SKIP_DUPLICATES"])
    .default("FAIL_ON_DUPLICATE"),
});
const commitSchema = z.object({ skip_invalid_rows: z.boolean().optional().default(false) });

function serializeJob(j: {
  id: string;
  uploaded_by_id: string;
  department_id: string;
  class_section_id: string;
  original_filename: string;
  file_size_bytes: number;
  file_sha256: string;
  available_sheets: unknown;
  selected_sheet: string;
  detected_headers: unknown;
  column_mapping: unknown;
  duplicate_policy: string;
  status: string;
  total_rows: number;
  inserted_rows: number;
  skipped_rows: number;
  duplicate_rows: number;
  failed_rows: number;
  row_errors: unknown;
  created_at: Date;
  completed_at: Date | null;
  uploaded_by: { full_name: string };
  class_section: { name: string };
  department: { name: string };
}) {
  return {
    id: j.id,
    uploaded_by: j.uploaded_by_id,
    uploaded_by_name: j.uploaded_by.full_name,
    department: j.department_id,
    department_name: j.department.name,
    class_section: j.class_section_id,
    class_section_name: j.class_section.name,
    original_filename: j.original_filename,
    file_size_bytes: j.file_size_bytes,
    file_sha256: j.file_sha256,
    available_sheets: j.available_sheets,
    selected_sheet: j.selected_sheet,
    detected_headers: j.detected_headers,
    column_mapping: j.column_mapping,
    duplicate_policy: j.duplicate_policy,
    status: j.status,
    total_rows: j.total_rows,
    inserted_rows: j.inserted_rows,
    skipped_rows: j.skipped_rows,
    duplicate_rows: j.duplicate_rows,
    failed_rows: j.failed_rows,
    row_errors: j.row_errors,
    created_at: j.created_at.toISOString(),
    completed_at: j.completed_at?.toISOString() ?? null,
  };
}

async function getAuthorizedJob(
  user: NonNullable<import("fastify").FastifyRequest["user"]>,
  jobId: string
) {
  const job = await prisma.excelImportJob.findUnique({ where: { id: jobId } });
  if (!job) throw new NotFoundError("Import job not found.");
  const univIds = getScopedUniversityIds(user);
  if (univIds !== null && !univIds.has(job.university_id)) {
    throw new PermissionDeniedError("You do not have access to this import job.");
  }
  const deptIds = getScopedDepartmentIds(user);
  if (deptIds !== null && !deptIds.has(job.department_id)) {
    throw new PermissionDeniedError("You do not have access to another department's import job.");
  }
  return job;
}

export async function importsRoutes(app: FastifyInstance) {
  app.post(
    "/students/upload/",
    { preHandler: [requireDepartmentAdminOrAbove] },
    async (request, reply) => {
      let classSectionId = "";
      let filename = "";
      let fileBuffer: Buffer | null = null;

      const parts = request.parts();
      for await (const part of parts) {
        if (part.type === "file") {
          filename = part.filename || "";
          fileBuffer = await part.toBuffer();
        } else if (part.fieldname === "class_section") {
          classSectionId = String(part.value || "").trim();
        }
      }

      if (!fileBuffer || !filename) {
        throw new ValidationError({ file: "Excel file is required." });
      }
      if (!classSectionId) {
        throw new ValidationError({ class_section: "class_section UUID is required." });
      }

      const cls = await prisma.classSection.findFirst({
        where: { id: classSectionId, is_deleted: false },
        include: { course: { include: { department: true } } },
      });
      if (!cls) throw new NotFoundError("Class section not found.");

      const univIds = getScopedUniversityIds(request.user!);
      if (univIds !== null && !univIds.has(cls.course.department.university_id)) {
        throw new PermissionDeniedError("Cannot upload students for another university's class.");
      }
      const deptIds = getScopedDepartmentIds(request.user!);
      if (deptIds !== null && !deptIds.has(cls.course.department_id)) {
        throw new PermissionDeniedError("Cannot upload students for another department's class.");
      }

      const job = await createExcelImportJob({
        filename,
        buffer: fileBuffer,
        classSectionId: cls.id,
        userId: request.user!.id,
        request,
      });
      return reply.status(201).send(serializeJob(job));
    }
  );

  app.post(
    "/students/:jobId/inspect-sheet/",
    { preHandler: [requireDepartmentAdminOrAbove] },
    async (request) => {
      const { jobId } = request.params as { jobId: string };
      const job = await getAuthorizedJob(request.user!, jobId);
      const body = inspectSchema.parse(request.body);
      const updated = await inspectJobSheet(job.id, body.selected_sheet);
      return serializeJob(updated);
    }
  );

  app.post(
    "/students/:jobId/preview/",
    { preHandler: [requireDepartmentAdminOrAbove] },
    async (request) => {
      const { jobId } = request.params as { jobId: string };
      const job = await getAuthorizedJob(request.user!, jobId);
      const body = previewSchema.parse(request.body);
      return previewExcelImportJob({
        jobId: job.id,
        selectedSheet: body.selected_sheet,
        columnMapping: body.column_mapping,
        duplicatePolicy: body.duplicate_policy,
      });
    }
  );

  app.post(
    "/students/:jobId/commit/",
    { preHandler: [requireDepartmentAdminOrAbove] },
    async (request) => {
      const { jobId } = request.params as { jobId: string };
      const job = await getAuthorizedJob(request.user!, jobId);
      const body = commitSchema.parse(request.body || {});
      const completed = await commitExcelImportJob({
        jobId: job.id,
        skipInvalidRows: body.skip_invalid_rows,
        actorId: request.user!.id,
        request,
      });
      return serializeJob(completed);
    }
  );

  app.get(
    "/students/:jobId/error-report/",
    { preHandler: [requireDepartmentAdminOrAbove] },
    async (request, reply) => {
      const { jobId } = request.params as { jobId: string };
      const job = await getAuthorizedJob(request.user!, jobId);
      if (!job.error_report_path) {
        throw new NotFoundError("No error report exists for this import job.");
      }
      const rootDir = path.resolve(getImportsDir());
      const resolvedPath = path.resolve(job.error_report_path);
      if (!resolvedPath.startsWith(rootDir + path.sep) || !fs.existsSync(resolvedPath)) {
        throw new NotFoundError("No error report exists for this import job.");
      }
      const bytes = fs.readFileSync(resolvedPath);
      return reply
        .header(
          "Content-Type",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        )
        .header("Content-Disposition", `attachment; filename="import_errors_${job.id}.xlsx"`)
        .send(bytes);
    }
  );

  app.get(
    "/students/history/",
    { preHandler: [requireDepartmentAdminOrAbove] },
    async (request) => {
      const { page, pageSize, skip, take } = parsePagination(request);
      const univIds = getScopedUniversityIds(request.user!);
      const deptIds = getScopedDepartmentIds(request.user!);
      const where = {
        ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
        ...(deptIds !== null ? { department_id: { in: Array.from(deptIds) } } : {}),
      };
      const [count, rows] = await Promise.all([
        prisma.excelImportJob.count({ where }),
        prisma.excelImportJob.findMany({
          where,
          include: {
            uploaded_by: { select: { full_name: true } },
            class_section: { select: { name: true } },
            department: { select: { name: true } },
          },
          orderBy: { created_at: "desc" },
          skip,
          take,
        }),
      ]);
      return buildPaginatedResponse({
        count,
        results: rows.map(serializeJob),
        page,
        pageSize,
        request,
      });
    }
  );
}
