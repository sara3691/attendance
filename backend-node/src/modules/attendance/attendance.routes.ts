import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { NotFoundError, PermissionDeniedError } from "../../common/errors.js";
import { buildPaginatedResponse, parsePagination } from "../../common/pagination.js";
import { prisma } from "../../db/prisma.js";
import {
  getScopedDepartmentIds,
  getScopedUniversityIds,
  getUserRoles,
  requireDepartmentAdminOrAbove,
  requireTeachingStaffOrAbove,
  RoleChoices,
} from "../accounts/permissions.js";
import {
  cancelAttendanceSession,
  correctAttendanceRecords,
  openAttendanceSession,
  openExtraAttendanceSession,
  scanStudentQrAttendance,
  submitAttendanceSession,
} from "./attendance.service.js";

const submitStatusEnum = z.enum(["PRESENT", "ABSENT", "OD", "EXEMPTED"]);

const openSchema = z.object({
  timetable_session: z.string().uuid(),
  academic_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const openExtraSchema = z.object({
  class_section: z.string().uuid(),
  subject: z.string().uuid(),
  period_number: z.number().int().min(1).max(20),
  start_time: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/),
  end_time: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/),
  academic_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const recordInputSchema = z.object({
  student_enrollment: z.string().uuid(),
  status: submitStatusEnum,
  remarks: z.string().optional().default(""),
});

const submitSchema = z.object({
  records: z.array(recordInputSchema).min(1),
  lock_immediately: z.boolean().optional().default(true),
});

const correctSchema = z.object({
  reason: z.string().trim().min(3),
  corrections: z.array(recordInputSchema).min(1),
});

const cancelSchema = z.object({
  cancellation_reason: z.string().trim().min(3),
});

const scanQrSchema = z.object({
  qr_code: z.string().trim().min(1),
  status: z.enum(["PRESENT", "OD"]).optional().default("PRESENT"),
});

const attendanceInclude = {
  class_section: { include: { course: { include: { department: true } } } },
  subject: { select: { code: true, name: true } },
  scheduled_staff: { include: { user: { select: { full_name: true } } } },
  marked_by_staff: { include: { user: { select: { full_name: true } } } },
  records: {
    include: {
      student_enrollment: { include: { student: true } },
      correction_logs: {
        include: { corrected_by: { select: { full_name: true } } },
        orderBy: { corrected_at: "desc" },
      },
    },
    orderBy: [
      { student_enrollment: { roll_number: "asc" } },
      { student_enrollment: { student: { registration_number: "asc" } } },
    ],
  },
} satisfies Prisma.AttendanceSessionInclude;

type AttendanceWithIncludes = Prisma.AttendanceSessionGetPayload<{
  include: typeof attendanceInclude;
}>;

function serializeAttendanceSession(s: AttendanceWithIncludes) {
  return {
    id: s.id,
    timetable_session: s.timetable_session_id,
    timetable_version: s.timetable_version_id,
    is_extra_session: s.timetable_session_id === null,
    class_section: s.class_section_id,
    class_section_label: `${s.class_section.course.code} ${s.class_section.name}`,
    subject: s.subject_id,
    subject_code: s.subject.code,
    subject_name: s.subject.name,
    scheduled_staff: s.scheduled_staff_id,
    scheduled_staff_name: s.scheduled_staff.user.full_name,
    marked_by_staff: s.marked_by_staff_id,
    marked_by_name: s.marked_by_staff?.user.full_name ?? null,
    academic_date: s.academic_date,
    period_number: s.period_number,
    start_time: s.start_time,
    end_time: s.end_time,
    status: s.status,
    cancellation_reason: s.cancellation_reason,
    submitted_at: s.submitted_at?.toISOString() ?? null,
    locked_at: s.locked_at?.toISOString() ?? null,
    records: s.records.map((r) => ({
      id: r.id,
      student_enrollment: r.student_enrollment_id,
      registration_number: r.student_enrollment.student.registration_number,
      full_name: r.student_enrollment.student.full_name,
      roll_number: r.student_enrollment.roll_number,
      status: r.status,
      remarks: r.remarks,
      marked_at: r.marked_at?.toISOString() ?? null,
      correction_logs: r.correction_logs.map((cl) => ({
        id: cl.id,
        previous_status: cl.previous_status,
        new_status: cl.new_status,
        reason: cl.reason,
        corrected_by_name: cl.corrected_by.full_name,
        corrected_at: cl.corrected_at.toISOString(),
      })),
    })),
  };
}

function buildAttendanceScopeWhere(
  user: NonNullable<import("fastify").FastifyRequest["user"]>
): Prisma.AttendanceSessionWhereInput {
  const roles = getUserRoles(user);
  if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
    return {
      OR: [
        { scheduled_staff: { user_id: user.id, is_active: true, is_deleted: false } },
        { marked_by_staff: { user_id: user.id, is_active: true, is_deleted: false } },
        {
          class_section: {
            staff_assignments: {
              some: {
                staff: { user_id: user.id, is_active: true, is_deleted: false },
                is_active: true,
                is_deleted: false,
              },
            },
          },
        },
        {
          timetable_session: {
            substitute_approval: {
              some: { approved_substitute: { user_id: user.id, is_active: true, is_deleted: false } },
            },
          },
        },
      ],
    };
  }
  const univIds = getScopedUniversityIds(user);
  const deptIds = getScopedDepartmentIds(user);
  if (univIds === null && deptIds === null) return {};
  return {
    class_section: {
      course: {
        ...(deptIds !== null ? { department_id: { in: Array.from(deptIds) } } : {}),
        ...(univIds !== null ? { department: { university_id: { in: Array.from(univIds) } } } : {}),
      },
    },
  };
}

export async function attendanceRoutes(app: FastifyInstance) {
  app.get("/sessions/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as {
      class_section?: string;
      subject?: string;
      status?: string;
      date?: string;
      academic_date?: string;
    };
    const scopeWhere = buildAttendanceScopeWhere(request.user!);
    const filterWhere: Prisma.AttendanceSessionWhereInput = {
      ...(q.class_section ? { class_section_id: q.class_section } : {}),
      ...(q.subject ? { subject_id: q.subject } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.academic_date || q.date ? { academic_date: q.academic_date || q.date } : {}),
    };
    const where: Prisma.AttendanceSessionWhereInput = { AND: [scopeWhere, filterWhere] };
    const [count, rows] = await Promise.all([
      prisma.attendanceSession.count({ where }),
      prisma.attendanceSession.findMany({
        where,
        include: attendanceInclude,
        orderBy: [{ academic_date: "desc" }, { period_number: "asc" }],
        skip,
        take,
      }),
    ]);
    return buildPaginatedResponse({
      count,
      results: rows.map(serializeAttendanceSession),
      page,
      pageSize,
      request,
    });
  });

  app.get("/sessions/:pk/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { pk } = request.params as { pk: string };
    const where = buildAttendanceScopeWhere(request.user!);
    const row = await prisma.attendanceSession.findFirst({
      where: { ...where, id: pk },
      include: attendanceInclude,
    });
    if (!row) throw new NotFoundError("Attendance session not found.");
    return serializeAttendanceSession(row);
  });

  app.post("/sessions/open/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const body = openSchema.parse(request.body);
    const sessionId = await openAttendanceSession({
      timetableSessionId: body.timetable_session,
      user: request.user!,
      academicDate: body.academic_date,
    });
    const full = await prisma.attendanceSession.findUniqueOrThrow({
      where: { id: sessionId },
      include: attendanceInclude,
    });
    return serializeAttendanceSession(full);
  });

  app.post(
    "/sessions/open-extra/",
    { preHandler: [requireTeachingStaffOrAbove] },
    async (request) => {
      const body = openExtraSchema.parse(request.body);
      const sessionId = await openExtraAttendanceSession({
        classSectionId: body.class_section,
        subjectId: body.subject,
        periodNumber: body.period_number,
        startTime: body.start_time,
        endTime: body.end_time,
        user: request.user!,
        academicDate: body.academic_date,
      });
      const full = await prisma.attendanceSession.findUniqueOrThrow({
        where: { id: sessionId },
        include: attendanceInclude,
      });
      return serializeAttendanceSession(full);
    }
  );

  app.post(
    "/sessions/:pk/scan-qr/",
    { preHandler: [requireTeachingStaffOrAbove] },
    async (request) => {
      const { pk } = request.params as { pk: string };
      const where = buildAttendanceScopeWhere(request.user!);
      const existing = await prisma.attendanceSession.findFirst({ where: { ...where, id: pk } });
      if (!existing) throw new NotFoundError("Attendance session not found.");

      const body = scanQrSchema.parse(request.body);
      const scanRes = await scanStudentQrAttendance({
        sessionId: existing.id,
        qrCode: body.qr_code,
        status: body.status,
        user: request.user!,
      });
      const full = await prisma.attendanceSession.findUniqueOrThrow({
        where: { id: scanRes.sessionId },
        include: attendanceInclude,
      });
      return {
        ...scanRes,
        session: serializeAttendanceSession(full),
      };
    }
  );

  app.post(
    "/sessions/:pk/submit/",
    { preHandler: [requireTeachingStaffOrAbove] },
    async (request) => {
      const { pk } = request.params as { pk: string };
      const where = buildAttendanceScopeWhere(request.user!);
      const existing = await prisma.attendanceSession.findFirst({ where: { ...where, id: pk } });
      if (!existing) throw new NotFoundError("Attendance session not found.");

      const body = submitSchema.parse(request.body);
      const updatedId = await submitAttendanceSession({
        sessionId: existing.id,
        records: body.records,
        user: request.user!,
        lockImmediately: body.lock_immediately,
        request,
      });
      const full = await prisma.attendanceSession.findUniqueOrThrow({
        where: { id: updatedId },
        include: attendanceInclude,
      });
      return serializeAttendanceSession(full);
    }
  );

  app.post(
    "/sessions/:pk/correct/",
    { preHandler: [requireDepartmentAdminOrAbove] },
    async (request) => {
      const { pk } = request.params as { pk: string };
      const where = buildAttendanceScopeWhere(request.user!);
      const existing = await prisma.attendanceSession.findFirst({
        where: { ...where, id: pk },
        include: { class_section: { include: { course: true } } },
      });
      if (!existing) throw new NotFoundError("Attendance session not found.");

      const deptIds = getScopedDepartmentIds(request.user!);
      if (deptIds !== null && !deptIds.has(existing.class_section.course.department_id)) {
        throw new PermissionDeniedError("Cannot correct attendance for another department.");
      }
      const body = correctSchema.parse(request.body);
      const updatedId = await correctAttendanceRecords({
        sessionId: existing.id,
        corrections: body.corrections,
        reason: body.reason,
        actor: request.user!,
        request,
      });
      const full = await prisma.attendanceSession.findUniqueOrThrow({
        where: { id: updatedId },
        include: attendanceInclude,
      });
      return serializeAttendanceSession(full);
    }
  );

  app.post(
    "/sessions/:pk/cancel/",
    { preHandler: [requireDepartmentAdminOrAbove] },
    async (request) => {
      const { pk } = request.params as { pk: string };
      const where = buildAttendanceScopeWhere(request.user!);
      const existing = await prisma.attendanceSession.findFirst({
        where: { ...where, id: pk },
        include: { class_section: { include: { course: true } } },
      });
      if (!existing) throw new NotFoundError("Attendance session not found.");

      const deptIds = getScopedDepartmentIds(request.user!);
      if (deptIds !== null && !deptIds.has(existing.class_section.course.department_id)) {
        throw new PermissionDeniedError("Cannot cancel sessions for another department.");
      }
      const body = cancelSchema.parse(request.body);
      const updatedId = await cancelAttendanceSession({
        sessionId: existing.id,
        reason: body.cancellation_reason,
        actor: request.user!,
        request,
      });
      const full = await prisma.attendanceSession.findUniqueOrThrow({
        where: { id: updatedId },
        include: attendanceInclude,
      });
      return serializeAttendanceSession(full);
    }
  );
}
