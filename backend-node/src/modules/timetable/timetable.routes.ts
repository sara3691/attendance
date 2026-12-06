import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { NotFoundError, PermissionDeniedError, ValidationError } from "../../common/errors.js";
import { buildPaginatedResponse, parsePagination } from "../../common/pagination.js";
import { getCalendarWeekday, getUniversityToday, isValidCalendarDate } from "../../common/timezone.js";
import { prisma } from "../../db/prisma.js";
import {
  getScopedDepartmentIds,
  getScopedUniversityIds,
  getUserRoles,
  requireDepartmentAdminOrAbove,
  requireTeachingStaffOrAbove,
  requireUniversityAdmin,
  RoleChoices,
} from "../accounts/permissions.js";
import { getApplicableHoliday, selectBlockingHoliday } from "../holidays/holidays.service.js";
import {
  publishTimetableVersion,
  resolveEffectiveDaySchedule,
  validateTimetableSessionConflicts,
} from "./timetable.service.js";

const timeRegex = /^\d{2}:\d{2}(:\d{2})?$/;
function normalizeTime(t: string): string {
  return t.length === 5 ? `${t}:00` : t;
}

const configCreateSchema = z.object({
  university: z.string().uuid(),
  regular_weekdays: z
    .array(z.number().int().min(0).max(6))
    .min(1)
    .default([0, 1, 2, 3, 4]),
});

const periodCreateSchema = z.object({
  university: z.string().uuid(),
  name: z.string().min(1).max(64),
  period_number: z.number().int().min(1),
  start_time: z.string().regex(timeRegex),
  end_time: z.string().regex(timeRegex),
  is_break: z.boolean().optional().default(false),
  is_active: z.boolean().optional().default(true),
});

const versionCreateSchema = z.object({
  class_section: z.string().uuid(),
  is_saturday_custom: z.boolean().optional().default(false),
  notes: z.string().optional().default(""),
});

const sessionCreateSchema = z.object({
  timetable_version: z.string().uuid(),
  day_of_week: z.number().int().min(0).max(6),
  period_number: z.number().int().min(1),
  start_time: z.string().regex(timeRegex),
  end_time: z.string().regex(timeRegex),
  subject: z.string().uuid().nullable().optional(),
  staff: z.string().uuid().nullable().optional(),
  room_code: z.string().max(32).optional().default(""),
  is_break: z.boolean().optional().default(false),
});

const sessionUpdateSchema = sessionCreateSchema
  .omit({ timetable_version: true })
  .partial();

const overrideCreateSchema = z.object({
  university: z.string().uuid(),
  department: z.string().uuid().nullable().optional(),
  academic_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  class_section: z.string().uuid().nullable().optional(),
  mode: z.enum(["FOLLOW_WEEKDAY", "CUSTOM_VERSION", "SPECIAL_WORKING_DAY", "NO_CLASSES"]),
  follow_weekday: z.number().int().min(0).max(4).nullable().optional(),
  custom_timetable_version: z.string().uuid().nullable().optional(),
  reason: z.string().max(255).optional().default(""),
});

const sessionInclude = {
  subject: { select: { code: true, name: true } },
  staff: { include: { user: { select: { full_name: true } } } },
  timetable_version: {
    include: {
      class_section: {
        include: {
          course: { select: { id: true, code: true, name: true } },
          semester: { select: { name: true } },
        },
      },
    },
  },
} satisfies Prisma.TimetableSessionInclude;

type SessionWithIncludes = Prisma.TimetableSessionGetPayload<{
  include: typeof sessionInclude;
}>;

export function serializeTimetableSession(s: SessionWithIncludes) {
  const cls = s.timetable_version.class_section;
  return {
    id: s.id,
    timetable_version: s.timetable_version_id,
    class_section_id: cls.id,
    class_section_label: `${cls.course.code} ${cls.name} (${cls.semester.name})`,
    course_id: cls.course.id,
    course_code: cls.course.code,
    course_name: cls.course.name,
    day_of_week: s.day_of_week,
    period_number: s.period_number,
    start_time: s.start_time,
    end_time: s.end_time,
    subject: s.subject_id,
    subject_code: s.subject?.code ?? null,
    subject_name: s.subject?.name ?? null,
    staff: s.staff_id,
    staff_name: s.staff?.user.full_name ?? null,
    staff_employee_code: s.staff?.employee_code ?? null,
    room_code: s.room_code,
    is_break: s.is_break,
  };
}

const versionInclude = {
  class_section: {
    include: {
      course: { select: { code: true, department_id: true } },
      semester: { select: { name: true } },
    },
  },
  sessions: {
    include: sessionInclude,
    orderBy: [{ day_of_week: "asc" }, { period_number: "asc" }],
  },
} satisfies Prisma.TimetableVersionInclude;

type VersionWithIncludes = Prisma.TimetableVersionGetPayload<{
  include: typeof versionInclude;
}>;

function serializeVersion(v: VersionWithIncludes) {
  return {
    id: v.id,
    class_section: v.class_section_id,
    class_section_label: `${v.class_section.course.code} ${v.class_section.name} (${v.class_section.semester.name})`,
    version_number: v.version_number,
    status: v.status,
    is_saturday_custom: v.is_saturday_custom,
    effective_from: v.effective_from,
    effective_to: v.effective_to,
    published_at: v.published_at?.toISOString() ?? null,
    notes: v.notes,
    sessions: v.sessions.map(serializeTimetableSession),
    created_at: v.created_at.toISOString(),
  };
}

export async function timetableRoutes(app: FastifyInstance) {
  // ---- Configs ----
  app.get("/configs/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const univIds = getScopedUniversityIds(request.user!);
    const where = univIds !== null ? { university_id: { in: Array.from(univIds) } } : {};
    const [count, rows] = await Promise.all([
      prisma.timetableConfiguration.count({ where }),
      prisma.timetableConfiguration.findMany({ where, skip, take }),
    ]);
    return buildPaginatedResponse({
      count,
      results: rows.map((c) => ({
        id: c.id,
        university: c.university_id,
        regular_weekdays: c.regular_weekdays,
        created_at: c.created_at.toISOString(),
        updated_at: c.updated_at.toISOString(),
      })),
      page,
      pageSize,
      request,
    });
  });

  app.post("/configs/", { preHandler: [requireUniversityAdmin] }, async (request, reply) => {
    const body = configCreateSchema.parse(request.body);
    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(body.university)) {
      throw new PermissionDeniedError("Cannot configure timetable for another university.");
    }
    const weekdays = Array.from(new Set(body.regular_weekdays)).sort((a, b) => a - b);
    const obj = await prisma.timetableConfiguration.create({
      data: { university_id: body.university, regular_weekdays: weekdays },
    });
    return reply.status(201).send({
      id: obj.id,
      university: obj.university_id,
      regular_weekdays: obj.regular_weekdays,
      created_at: obj.created_at.toISOString(),
      updated_at: obj.updated_at.toISOString(),
    });
  });

  // ---- Period Templates ----
  app.get("/period-templates/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const univIds = getScopedUniversityIds(request.user!);
    const where = {
      is_deleted: false,
      ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
    };
    const [count, rows] = await Promise.all([
      prisma.periodTemplate.count({ where }),
      prisma.periodTemplate.findMany({ where, orderBy: { period_number: "asc" }, skip, take }),
    ]);
    return buildPaginatedResponse({
      count,
      results: rows.map((p) => ({
        id: p.id,
        university: p.university_id,
        name: p.name,
        period_number: p.period_number,
        start_time: p.start_time,
        end_time: p.end_time,
        is_break: p.is_break,
        is_active: p.is_active,
      })),
      page,
      pageSize,
      request,
    });
  });

  app.post("/period-templates/", { preHandler: [requireUniversityAdmin] }, async (request, reply) => {
    const body = periodCreateSchema.parse(request.body);
    const start = normalizeTime(body.start_time);
    const end = normalizeTime(body.end_time);
    if (end <= start) throw new ValidationError({ end_time: "End time must be after start time." });
    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(body.university)) {
      throw new PermissionDeniedError("Cannot create period template for another university.");
    }
    const obj = await prisma.periodTemplate.create({
      data: {
        university_id: body.university,
        name: body.name.trim(),
        period_number: body.period_number,
        start_time: start,
        end_time: end,
        is_break: body.is_break,
        is_active: body.is_active,
      },
    });
    return reply.status(201).send({
      id: obj.id,
      university: obj.university_id,
      name: obj.name,
      period_number: obj.period_number,
      start_time: obj.start_time,
      end_time: obj.end_time,
      is_break: obj.is_break,
      is_active: obj.is_active,
    });
  });

  // ---- Timetable Versions ----
  app.get("/versions/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as { class_section?: string };
    const roles = getUserRoles(request.user!);
    let where: Record<string, unknown> = {};

    if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
      where = {
        status: "PUBLISHED",
        class_section: {
          staff_assignments: {
            some: {
              staff: { user_id: request.user!.id },
              is_active: true,
              is_deleted: false,
            },
          },
        },
      };
    } else {
      const univIds = getScopedUniversityIds(request.user!);
      const deptIds = getScopedDepartmentIds(request.user!);
      if (univIds !== null || deptIds !== null) {
        where.class_section = {
          course: {
            ...(deptIds !== null ? { department_id: { in: Array.from(deptIds) } } : {}),
            ...(univIds !== null ? { department: { university_id: { in: Array.from(univIds) } } } : {}),
          },
        };
      }
      if (q.class_section) where.class_section_id = q.class_section;
    }

    const [count, rows] = await Promise.all([
      prisma.timetableVersion.count({ where }),
      prisma.timetableVersion.findMany({
        where,
        include: versionInclude,
        orderBy: { version_number: "desc" },
        skip,
        take,
      }),
    ]);

    return buildPaginatedResponse({
      count,
      results: rows.map(serializeVersion),
      page,
      pageSize,
      request,
    });
  });

  app.post("/versions/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const body = versionCreateSchema.parse(request.body);
    const cls = await prisma.classSection.findFirst({
      where: { id: body.class_section, is_deleted: false },
      include: { course: { include: { department: true } } },
    });
    if (!cls) throw new NotFoundError("Class section not found.");
    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(cls.course.department.university_id)) {
      throw new PermissionDeniedError("Cannot create timetable for another university.");
    }
    const deptIds = getScopedDepartmentIds(request.user!);
    if (deptIds !== null && !deptIds.has(cls.course.department_id)) {
      throw new PermissionDeniedError("Cannot create timetable for another department's class.");
    }

    const created = await prisma.$transaction(async (tx) => {
      const agg = await tx.timetableVersion.aggregate({
        where: { class_section_id: cls.id },
        _max: { version_number: true },
      });
      const nextNum = (agg._max.version_number ?? 0) + 1;
      return tx.timetableVersion.create({
        data: {
          class_section_id: cls.id,
          version_number: nextNum,
          status: "DRAFT",
          is_saturday_custom: body.is_saturday_custom,
          notes: body.notes,
        },
        include: versionInclude,
      });
    });

    return reply.status(201).send(serializeVersion(created));
  });

  app.get("/versions/:pk/preview/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { pk } = request.params as { pk: string };
    const v = await prisma.timetableVersion.findUnique({ where: { id: pk }, include: versionInclude });
    if (!v) throw new NotFoundError("Timetable version not found.");
    const roles = getUserRoles(request.user!);
    if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
      if (v.status !== "PUBLISHED") throw new NotFoundError("Timetable version not found.");
      const assigned = await prisma.staffSubjectAssignment.findFirst({
        where: {
          staff: { user_id: request.user!.id, is_deleted: false, is_active: true },
          class_section_id: v.class_section_id,
          is_active: true,
          is_deleted: false,
        },
      });
      if (!assigned) throw new NotFoundError("Timetable version not found.");
    } else {
      const univIds = getScopedUniversityIds(request.user!);
      const deptIds = getScopedDepartmentIds(request.user!);
      if (deptIds !== null && !deptIds.has(v.class_section.course.department_id)) {
        throw new NotFoundError("Timetable version not found.");
      }
      if (univIds !== null) {
        const dept = await prisma.department.findUnique({
          where: { id: v.class_section.course.department_id },
          select: { university_id: true },
        });
        if (!dept || !univIds.has(dept.university_id)) {
          throw new NotFoundError("Timetable version not found.");
        }
      }
    }
    return serializeVersion(v);
  });

  app.post("/versions/:pk/publish/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request) => {
    const { pk } = request.params as { pk: string };
    const v = await prisma.timetableVersion.findUnique({
      where: { id: pk },
      include: { class_section: { include: { course: { include: { department: true } } } } },
    });
    if (!v) throw new NotFoundError("Timetable version not found.");
    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(v.class_section.course.department.university_id)) {
      throw new PermissionDeniedError("Cannot publish timetable outside your university.");
    }
    const deptIds = getScopedDepartmentIds(request.user!);
    if (deptIds !== null && !deptIds.has(v.class_section.course.department_id)) {
      throw new PermissionDeniedError("Cannot publish timetable outside your department.");
    }
    await publishTimetableVersion({ versionId: v.id, actorId: request.user!.id, request });
    const full = await prisma.timetableVersion.findUniqueOrThrow({
      where: { id: v.id },
      include: versionInclude,
    });
    return serializeVersion(full);
  });

  app.post(
    "/versions/:pk/clone-draft/",
    { preHandler: [requireDepartmentAdminOrAbove] },
    async (request, reply) => {
      const { pk } = request.params as { pk: string };
      const source = await prisma.timetableVersion.findUnique({
        where: { id: pk },
        include: {
          class_section: { include: { course: { include: { department: true } } } },
          sessions: true,
        },
      });
      if (!source) throw new NotFoundError("Timetable version not found.");
      const univIds = getScopedUniversityIds(request.user!);
      if (univIds !== null && !univIds.has(source.class_section.course.department.university_id)) {
        throw new PermissionDeniedError("Cannot clone timetable outside your university.");
      }
      const deptIds = getScopedDepartmentIds(request.user!);
      if (deptIds !== null && !deptIds.has(source.class_section.course.department_id)) {
        throw new PermissionDeniedError("Cannot clone timetable outside your department.");
      }

      const cloned = await prisma.$transaction(async (tx) => {
        const agg = await tx.timetableVersion.aggregate({
          where: { class_section_id: source.class_section_id },
          _max: { version_number: true },
        });
        const newVer = await tx.timetableVersion.create({
          data: {
            class_section_id: source.class_section_id,
            version_number: (agg._max.version_number ?? 0) + 1,
            status: "DRAFT",
            is_saturday_custom: source.is_saturday_custom,
            notes: `Cloned from v${source.version_number}`,
          },
        });
        if (source.sessions.length) {
          await tx.timetableSession.createMany({
            data: source.sessions.map((s) => ({
              timetable_version_id: newVer.id,
              day_of_week: s.day_of_week,
              period_number: s.period_number,
              start_time: s.start_time,
              end_time: s.end_time,
              subject_id: s.subject_id,
              staff_id: s.staff_id,
              room_code: s.room_code,
              is_break: s.is_break,
            })),
          });
        }
        return tx.timetableVersion.findUniqueOrThrow({
          where: { id: newVer.id },
          include: versionInclude,
        });
      });

      return reply.status(201).send(serializeVersion(cloned));
    }
  );

  // ---- Timetable Sessions ----
  app.get("/sessions/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as { timetable_version?: string };
    const roles = getUserRoles(request.user!);
    let where: Record<string, unknown> = {};

    if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
      where = {
        timetable_version: { status: "PUBLISHED" },
        staff: { user_id: request.user!.id },
      };
    } else {
      const univIds = getScopedUniversityIds(request.user!);
      const deptIds = getScopedDepartmentIds(request.user!);
      if (univIds !== null || deptIds !== null) {
        where.timetable_version = {
          class_section: {
            course: {
              ...(deptIds !== null ? { department_id: { in: Array.from(deptIds) } } : {}),
              ...(univIds !== null ? { department: { university_id: { in: Array.from(univIds) } } } : {}),
            },
          },
        };
      }
      if (q.timetable_version) where.timetable_version_id = q.timetable_version;
    }

    const [count, rows] = await Promise.all([
      prisma.timetableSession.count({ where }),
      prisma.timetableSession.findMany({
        where,
        include: sessionInclude,
        orderBy: [{ day_of_week: "asc" }, { period_number: "asc" }],
        skip,
        take,
      }),
    ]);

    return buildPaginatedResponse({
      count,
      results: rows.map(serializeTimetableSession),
      page,
      pageSize,
      request,
    });
  });

  app.post("/sessions/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const body = sessionCreateSchema.parse(request.body);
    const version = await prisma.timetableVersion.findUnique({
      where: { id: body.timetable_version },
      include: { class_section: { include: { course: { include: { department: true } } } } },
    });
    if (!version) throw new NotFoundError("Timetable version not found.");
    if (version.status !== "DRAFT") {
      throw new ValidationError(
        "Cannot modify sessions on a PUBLISHED or ARCHIVED timetable version. Clone to a new draft first."
      );
    }

    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(version.class_section.course.department.university_id)) {
      throw new PermissionDeniedError("Cannot edit timetable sessions outside your university.");
    }
    const deptIds = getScopedDepartmentIds(request.user!);
    if (deptIds !== null && !deptIds.has(version.class_section.course.department_id)) {
      throw new PermissionDeniedError("Cannot edit timetable sessions outside your department.");
    }

    const start = normalizeTime(body.start_time);
    const end = normalizeTime(body.end_time);

    await validateTimetableSessionConflicts({
      versionId: version.id,
      dayOfWeek: body.day_of_week,
      periodNumber: body.period_number,
      startTime: start,
      endTime: end,
      subjectId: body.subject ?? null,
      staffId: body.staff ?? null,
      roomCode: body.room_code,
      isBreak: body.is_break,
    });

    const created = await prisma.timetableSession.create({
      data: {
        timetable_version_id: version.id,
        day_of_week: body.day_of_week,
        period_number: body.period_number,
        start_time: start,
        end_time: end,
        subject_id: body.subject ?? null,
        staff_id: body.staff ?? null,
        room_code: body.room_code,
        is_break: body.is_break,
      },
      include: sessionInclude,
    });
    return reply.status(201).send(serializeTimetableSession(created));
  });

  app.patch("/sessions/:pk/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request) => {
    const { pk } = request.params as { pk: string };
    const body = sessionUpdateSchema.parse(request.body);
    const existing = await prisma.timetableSession.findUnique({
      where: { id: pk },
      include: {
        timetable_version: {
          include: { class_section: { include: { course: { include: { department: true } } } } },
        },
      },
    });
    if (!existing) throw new NotFoundError("Timetable session not found.");
    if (existing.timetable_version.status !== "DRAFT") {
      throw new ValidationError(
        "Cannot modify sessions on a PUBLISHED or ARCHIVED timetable version. Clone to a new draft first."
      );
    }

    const univIds = getScopedUniversityIds(request.user!);
    if (
      univIds !== null &&
      !univIds.has(existing.timetable_version.class_section.course.department.university_id)
    ) {
      throw new PermissionDeniedError("Cannot edit timetable sessions outside your university.");
    }
    const deptIds = getScopedDepartmentIds(request.user!);
    if (
      deptIds !== null &&
      !deptIds.has(existing.timetable_version.class_section.course.department_id)
    ) {
      throw new PermissionDeniedError("Cannot edit timetable sessions outside your department.");
    }

    const nextDay = body.day_of_week ?? existing.day_of_week;
    const nextPeriod = body.period_number ?? existing.period_number;
    const nextStart = body.start_time ? normalizeTime(body.start_time) : existing.start_time;
    const nextEnd = body.end_time ? normalizeTime(body.end_time) : existing.end_time;
    const nextIsBreak = body.is_break ?? existing.is_break;
    const nextSubject = nextIsBreak
      ? null
      : body.subject !== undefined
        ? body.subject
        : existing.subject_id;
    const nextStaff = nextIsBreak
      ? null
      : body.staff !== undefined
        ? body.staff
        : existing.staff_id;
    const nextRoom = body.room_code !== undefined ? body.room_code : existing.room_code;

    await validateTimetableSessionConflicts({
      versionId: existing.timetable_version_id,
      dayOfWeek: nextDay,
      periodNumber: nextPeriod,
      startTime: nextStart,
      endTime: nextEnd,
      subjectId: nextSubject,
      staffId: nextStaff,
      roomCode: nextRoom,
      isBreak: nextIsBreak,
      excludeSessionId: existing.id,
    });

    const updated = await prisma.timetableSession.update({
      where: { id: existing.id },
      data: {
        day_of_week: nextDay,
        period_number: nextPeriod,
        start_time: nextStart,
        end_time: nextEnd,
        subject_id: nextSubject,
        staff_id: nextStaff,
        room_code: nextRoom,
        is_break: nextIsBreak,
      },
      include: sessionInclude,
    });
    return serializeTimetableSession(updated);
  });

  app.delete("/sessions/:pk/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const { pk } = request.params as { pk: string };
    const existing = await prisma.timetableSession.findUnique({
      where: { id: pk },
      include: {
        timetable_version: {
          include: { class_section: { include: { course: { include: { department: true } } } } },
        },
      },
    });
    if (!existing) throw new NotFoundError("Timetable session not found.");
    const univIds = getScopedUniversityIds(request.user!);
    if (
      univIds !== null &&
      !univIds.has(existing.timetable_version.class_section.course.department.university_id)
    ) {
      throw new PermissionDeniedError("Cannot delete sessions outside your university.");
    }
    const deptIds = getScopedDepartmentIds(request.user!);
    if (
      deptIds !== null &&
      !deptIds.has(existing.timetable_version.class_section.course.department_id)
    ) {
      throw new PermissionDeniedError("Cannot delete sessions outside your department.");
    }
    if (existing.timetable_version.status !== "DRAFT") {
      throw new ValidationError(
        "Cannot delete sessions from a PUBLISHED or ARCHIVED timetable version."
      );
    }
    await prisma.timetableSession.delete({ where: { id: existing.id } });
    return reply.status(204).send();
  });

  // ---- Saturday Overrides ----
  app.get("/saturday-overrides/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const univIds = getScopedUniversityIds(request.user!);
    const deptIds = getScopedDepartmentIds(request.user!);
    const where: Record<string, unknown> = univIds !== null ? { university_id: { in: Array.from(univIds) } } : {};
    if (deptIds !== null) {
      where.OR = [
        { department_id: { in: Array.from(deptIds) } },
        { department_id: null, class_section_id: null },
        { class_section: { course: { department_id: { in: Array.from(deptIds) } } } },
      ];
    }
    const [count, rows] = await Promise.all([
      prisma.saturdayOverride.count({ where }),
      prisma.saturdayOverride.findMany({ where, orderBy: { academic_date: "desc" }, skip, take }),
    ]);
    return buildPaginatedResponse({
      count,
      results: rows.map((o) => ({
        id: o.id,
        university: o.university_id,
        department: o.department_id,
        academic_date: o.academic_date,
        class_section: o.class_section_id,
        mode: o.mode,
        follow_weekday: o.follow_weekday,
        custom_timetable_version: o.custom_timetable_version_id,
        reason: o.reason,
        created_at: o.created_at.toISOString(),
      })),
      page,
      pageSize,
      request,
    });
  });

  app.post(
    "/saturday-overrides/",
    { preHandler: [requireDepartmentAdminOrAbove] },
    async (request, reply) => {
      const body = overrideCreateSchema.parse(request.body);
      if (!isValidCalendarDate(body.academic_date)) {
        throw new ValidationError({ academic_date: "Invalid calendar date." });
      }
      const univIds = getScopedUniversityIds(request.user!);
      if (univIds !== null && !univIds.has(body.university)) {
        throw new PermissionDeniedError("Cannot configure Saturday overrides for another university.");
      }
      const deptIds = getScopedDepartmentIds(request.user!);
      let resolvedDeptId = body.department ?? null;
      if (body.class_section) {
        const cls = await prisma.classSection.findFirst({
          where: { id: body.class_section, is_deleted: false },
          include: { course: { include: { department: true } } },
        });
        if (!cls || cls.course.department.university_id !== body.university) {
          throw new ValidationError({ class_section: "Class section does not belong to selected university." });
        }
        if (deptIds !== null && !deptIds.has(cls.course.department_id)) {
          throw new PermissionDeniedError(
            "Department Admin can only configure Saturday overrides for their own department classes."
          );
        }
        resolvedDeptId = resolvedDeptId ?? cls.course.department_id;
      } else if (body.department) {
        const dept = await prisma.department.findFirst({
          where: { id: body.department, is_deleted: false },
        });
        if (!dept || dept.university_id !== body.university) {
          throw new ValidationError({ department: "Department does not belong to selected university." });
        }
        if (deptIds !== null && !deptIds.has(dept.id)) {
          throw new PermissionDeniedError(
            "Department Admin can only configure Saturday overrides for their own department."
          );
        }
      } else if (deptIds !== null) {
        throw new PermissionDeniedError(
          "Department Admin must select their department or a class section in their department."
        );
      }

      if (body.mode === "FOLLOW_WEEKDAY" || body.mode === "CUSTOM_VERSION") {
        if (getCalendarWeekday(body.academic_date) !== 5) {
          throw new ValidationError({ academic_date: "Selected date must be a Saturday." });
        }
      }
      if (body.mode === "FOLLOW_WEEKDAY" && body.follow_weekday == null) {
        throw new ValidationError({
          follow_weekday: "follow_weekday (0-4) is required for FOLLOW_WEEKDAY mode.",
        });
      }
      if (body.mode === "CUSTOM_VERSION") {
        if (!body.custom_timetable_version) {
          throw new ValidationError({
            custom_timetable_version: "A PUBLISHED custom timetable version is required.",
          });
        }
        const ver = await prisma.timetableVersion.findUnique({
          where: { id: body.custom_timetable_version },
          include: { class_section: { include: { course: { include: { department: true } } } } },
        });
        if (
          !ver ||
          ver.status !== "PUBLISHED" ||
          ver.class_section.course.department.university_id !== body.university
        ) {
          throw new ValidationError({
            custom_timetable_version: "A PUBLISHED custom timetable version in the same university is required.",
          });
        }
      }

      const obj = await prisma.saturdayOverride.create({
        data: {
          university_id: body.university,
          department_id: resolvedDeptId,
          academic_date: body.academic_date,
          class_section_id: body.class_section ?? null,
          mode: body.mode,
          follow_weekday: body.follow_weekday ?? null,
          custom_timetable_version_id: body.custom_timetable_version ?? null,
          reason: body.reason,
          created_by_id: request.user!.id,
        },
      });
      return reply.status(201).send({
        id: obj.id,
        university: obj.university_id,
        department: obj.department_id,
        academic_date: obj.academic_date,
        class_section: obj.class_section_id,
        mode: obj.mode,
        follow_weekday: obj.follow_weekday,
        custom_timetable_version: obj.custom_timetable_version_id,
        reason: obj.reason,
        created_at: obj.created_at.toISOString(),
      });
    }
  );

  app.delete(
    "/saturday-overrides/:pk/",
    { preHandler: [requireDepartmentAdminOrAbove] },
    async (request, reply) => {
      const { pk } = request.params as { pk: string };
      const univIds = getScopedUniversityIds(request.user!);
      const deptIds = getScopedDepartmentIds(request.user!);
      const existing = await prisma.saturdayOverride.findFirst({
        where: {
          id: pk,
          ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
        },
      });
      if (!existing) throw new NotFoundError("Saturday override not found.");
      if (deptIds !== null && (!existing.department_id || !deptIds.has(existing.department_id))) {
        throw new PermissionDeniedError("Cannot delete university-wide or other department overrides.");
      }
      await prisma.saturdayOverride.delete({ where: { id: existing.id } });
      return reply.status(204).send();
    }
  );

  app.get("/todays-effective-sessions/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const q = request.query as {
      date?: string;
      class_section?: string;
      course?: string;
      subject?: string;
    };
    const targetDate = q.date && isValidCalendarDate(q.date) ? q.date : getUniversityToday();
    const calWeekday = getCalendarWeekday(targetDate);
    const roles = getUserRoles(request.user!);
    const isStaffOnly = roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF);
    const univIds = getScopedUniversityIds(request.user!);
    const deptIds = getScopedDepartmentIds(request.user!);

    const staffProfile = await prisma.staffProfile.findFirst({
      where: { user_id: request.user!.id, is_deleted: false, is_active: true },
    });

    if (isStaffOnly && !staffProfile) {
      return { date: targetDate, weekday: calWeekday, sessions: [], blocked_classes: [] };
    }

    const activeStaffLeave = staffProfile
      ? await prisma.leaveRequest.findFirst({
          where: {
            staff_id: staffProfile.id,
            status: "APPROVED",
            start_date: { lte: targetDate },
            end_date: { gte: targetDate },
          },
          select: { id: true },
        })
      : null;

    if (isStaffOnly && activeStaffLeave) {
      return {
        date: targetDate,
        weekday: calWeekday,
        sessions: [],
        blocked_classes: [
          {
            class_section_id: "",
            class_section_label: "Leave Active",
            reason: `Approved leave active on ${targetDate}`,
          },
        ],
      };
    }

    const classWhere: Prisma.ClassSectionWhereInput = {
      is_deleted: false,
      is_active: true,
      ...(q.class_section ? { id: q.class_section } : {}),
      course: {
        is_deleted: false,
        ...(q.course ? { id: q.course } : {}),
        ...(deptIds !== null ? { department_id: { in: Array.from(deptIds) } } : {}),
        ...(univIds !== null ? { department: { university_id: { in: Array.from(univIds) } } } : {}),
      },
    };

    const publishedVersions = await prisma.timetableVersion.findMany({
      where: {
        status: { in: ["PUBLISHED", "ARCHIVED"] },
        AND: [
          { OR: [{ effective_from: null }, { effective_from: { lte: targetDate } }] },
          { OR: [{ effective_to: null }, { effective_to: { gt: targetDate } }] },
        ],
        class_section: classWhere,
      },
      include: {
        class_section: {
          include: {
            semester: true,
            course: { include: { department: true } },
          },
        },
        sessions: {
          where: {
            is_break: false,
            subject_id: q.subject ? q.subject : { not: null },
            staff_id: { not: null },
          },
          include: sessionInclude,
          orderBy: { period_number: "asc" },
        },
      },
      orderBy: [{ status: "desc" }, { version_number: "desc" }],
    });

    const classResolutionCache = new Map<
      string,
      {
        resolution: Awaited<ReturnType<typeof resolveEffectiveDaySchedule>>;
        holidays: Awaited<ReturnType<typeof prisma.holiday.findMany>>;
      }
    >();

    const getClassDayContext = async (cls: {
      id: string;
      course: { department_id: string; department: { university_id: string } };
    }) => {
      let resolved = classResolutionCache.get(cls.id);
      if (!resolved) {
        const [resolution, holidays] = await Promise.all([
          resolveEffectiveDaySchedule({
            targetDate,
            classSectionId: cls.id,
            universityId: cls.course.department.university_id,
            departmentId: cls.course.department_id,
          }),
          prisma.holiday.findMany({
            where: {
              is_deleted: false,
              university_id: cls.course.department.university_id,
              date: targetDate,
              OR: [
                { class_section_id: cls.id },
                { class_section_id: null, department_id: cls.course.department_id },
                { class_section_id: null, department_id: null },
              ],
            },
          }),
        ]);
        resolved = { resolution, holidays };
        classResolutionCache.set(cls.id, resolved);
      }
      return resolved;
    };

    const effectiveItems: Array<{
      session: SessionWithIncludes;
      isSubstitute: boolean;
      effectiveSource: string;
    }> = [];
    const blockedClasses: Array<{ class_section_id: string; class_section_label: string; reason: string }> = [];
    const seenClassBlock = new Set<string>();
    const seenRegularClass = new Set<string>();

    for (const tv of publishedVersions) {
      const cls = tv.class_section;
      if (targetDate < cls.semester.start_date || targetDate > cls.semester.end_date) continue;

      const { resolution, holidays } = await getClassDayContext(cls);
      if (!resolution.allowed) {
        if (!seenClassBlock.has(cls.id)) {
          seenClassBlock.add(cls.id);
          blockedClasses.push({
            class_section_id: cls.id,
            class_section_label: `${cls.course.code} ${cls.name}`,
            reason: resolution.reason || "No classes scheduled",
          });
        }
        continue;
      }

      if (resolution.customVersionId) {
        if (tv.id !== resolution.customVersionId) continue;
      } else {
        if (tv.is_saturday_custom) continue;
        if (seenRegularClass.has(cls.id)) continue;
        seenRegularClass.add(cls.id);
      }

      for (const s of tv.sessions) {
        if (!resolution.customVersionId && s.day_of_week !== resolution.effectiveWeekday) continue;
        if (isStaffOnly && s.staff_id !== staffProfile?.id) continue;
        if (selectBlockingHoliday(holidays, s.start_time)) continue;

        effectiveItems.push({
          session: s,
          isSubstitute: false,
          effectiveSource: resolution.overrideMode || "REGULAR",
        });
      }
    }

    // Include approved substitute duties for this staff member on targetDate
    if (staffProfile) {
      const subApprovals = await prisma.substituteApproval.findMany({
        where: {
          approved_substitute_id: staffProfile.id,
          valid_date: targetDate,
        },
        include: {
          timetable_session: {
            include: {
              ...sessionInclude,
              timetable_version: {
                include: {
                  class_section: {
                    include: {
                      course: { include: { department: true } },
                      semester: true,
                    },
                  },
                },
              },
            },
          },
        },
      });
      for (const sub of subApprovals) {
        const s = sub.timetable_session;
        if (s.is_break || !s.subject_id || !s.staff_id) continue;
        const tv = s.timetable_version;
        const cls = tv.class_section;
        if (q.class_section && cls.id !== q.class_section) continue;
        if (q.course && cls.course.id !== q.course) continue;
        if (q.subject && s.subject_id !== q.subject) continue;
        if (targetDate < cls.semester.start_date || targetDate > cls.semester.end_date) continue;

        const { resolution, holidays } = await getClassDayContext(cls);
        if (!resolution.allowed) continue;
        if (selectBlockingHoliday(holidays, s.start_time)) continue;

        if (!effectiveItems.some((item) => item.session.id === s.id)) {
          effectiveItems.push({
            session: s,
            isSubstitute: true,
            effectiveSource: "SUBSTITUTE",
          });
        }
      }
    }

    effectiveItems.sort((a, b) => a.session.period_number - b.session.period_number);

    // Match opened attendance sessions by (class_section_id, academic_date, period_number)
    // so historical sessions marked before an intra-day timetable change remain cleanly linked.
    const classIds = Array.from(
      new Set(effectiveItems.map((i) => i.session.timetable_version.class_section_id))
    );
    const openedRows = classIds.length
      ? await prisma.attendanceSession.findMany({
          where: {
            class_section_id: { in: classIds },
            academic_date: targetDate,
            status: { not: "CANCELLED" },
          },
          select: { id: true, class_section_id: true, period_number: true, status: true },
        })
      : [];
    const openedMap = new Map(
      openedRows.map((o) => [`${o.class_section_id}:${o.period_number}`, o])
    );

    return {
      date: targetDate,
      weekday: calWeekday,
      sessions: effectiveItems.map((item) => {
        const att = openedMap.get(
          `${item.session.timetable_version.class_section_id}:${item.session.period_number}`
        );
        return {
          ...serializeTimetableSession(item.session),
          attendance_status: att?.status ?? "NOT_OPENED",
          attendance_session_id: att?.id ?? null,
          is_substitute: item.isSubstitute,
          effective_source: item.effectiveSource,
        };
      }),
      blocked_classes: blockedClasses,
    };
  });

  // ---- My Personal Schedule ----
  app.get("/my-schedule/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const today = getUniversityToday();
    const univIds = getScopedUniversityIds(request.user!);

    const [sessions, overrides, subApprovals, staffProfile] = await Promise.all([
      prisma.timetableSession.findMany({
        where: {
          timetable_version: { status: "PUBLISHED", is_saturday_custom: false },
          staff: { user_id: request.user!.id, is_deleted: false, is_active: true },
          is_break: false,
        },
        include: sessionInclude,
        orderBy: [{ day_of_week: "asc" }, { period_number: "asc" }],
      }),
      prisma.saturdayOverride.findMany({
        where: {
          academic_date: { gte: today },
          ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
        },
        orderBy: { academic_date: "asc" },
        take: 10,
      }),
      prisma.substituteApproval.findMany({
        where: {
          approved_substitute: { user_id: request.user!.id },
          valid_date: { gte: today },
          is_used: false,
        },
        include: {
          approved_substitute: { include: { user: { select: { full_name: true } } } },
          timetable_session: { include: sessionInclude },
        },
      }),
      prisma.staffProfile.findFirst({
        where: { user_id: request.user!.id, is_deleted: false, is_active: true },
      }),
    ]);

    // Also resolve what sessions apply TODAY (including Saturday FOLLOW_WEEKDAY / CUSTOM_VERSION overrides)
    const todayEffective: typeof sessions = [];
    if (staffProfile) {
      const seenIds = new Set<string>();
      const candidateClasses = Array.from(
        new Set(sessions.map((s) => s.timetable_version.class_section_id))
      );
      for (const csId of candidateClasses) {
        const clsObj = await prisma.classSection.findUnique({
          where: { id: csId },
          include: { course: { include: { department: true } } },
        });
        if (!clsObj) continue;
        const holiday = await getApplicableHoliday({
          universityId: clsObj.course.department.university_id,
          departmentId: clsObj.course.department_id,
          classSectionId: csId,
          targetDate: today,
        });
        if (holiday?.holiday_type === "FULL_DAY") continue;

        const eff = await resolveEffectiveDaySchedule({
          targetDate: today,
          classSectionId: csId,
          universityId: clsObj.course.department.university_id,
          departmentId: clsObj.course.department_id,
        });
        if (!eff.allowed || eff.effectiveWeekday === null) continue;

        if (eff.customVersionId) {
          const customSess = await prisma.timetableSession.findMany({
            where: {
              timetable_version_id: eff.customVersionId,
              staff_id: staffProfile.id,
              day_of_week: eff.effectiveWeekday,
              is_break: false,
            },
            include: sessionInclude,
            orderBy: { period_number: "asc" },
          });
          for (const s of customSess) {
            if (!seenIds.has(s.id)) {
              seenIds.add(s.id);
              todayEffective.push(s);
            }
          }
        } else {
          for (const s of sessions) {
            if (
              s.timetable_version.class_section_id === csId &&
              s.day_of_week === eff.effectiveWeekday &&
              !seenIds.has(s.id)
            ) {
              seenIds.add(s.id);
              todayEffective.push(s);
            }
          }
        }
      }
    }

    return {
      date: today,
      sessions: sessions.map(serializeTimetableSession),
      todays_effective_sessions: todayEffective.map(serializeTimetableSession),
      saturday_overrides: overrides.map((o) => ({
        id: o.id,
        university: o.university_id,
        department: o.department_id,
        academic_date: o.academic_date,
        class_section: o.class_section_id,
        mode: o.mode,
        follow_weekday: o.follow_weekday,
        custom_timetable_version: o.custom_timetable_version_id,
        reason: o.reason,
        created_at: o.created_at.toISOString(),
      })),
      substitute_assignments: subApprovals.map((a) => ({
        id: a.id,
        approved_substitute: a.approved_substitute_id,
        approved_substitute_name: a.approved_substitute.user.full_name,
        valid_date: a.valid_date,
        period_number: a.period_number,
        is_used: a.is_used,
        expires_at: a.expires_at.toISOString(),
        approved_at: a.approved_at.toISOString(),
        timetable_session: serializeTimetableSession(a.timetable_session),
      })),
    };
  });
}
