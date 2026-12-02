import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { NotFoundError, PermissionDeniedError, ValidationError } from "../../common/errors.js";
import { buildPaginatedResponse, parsePagination } from "../../common/pagination.js";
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
import { isValidCalendarDate } from "../../common/timezone.js";
import { AuditAction, recordAuditLog } from "../audit/audit.service.js";

const courseCreateSchema = z.object({
  department: z.string().uuid(),
  name: z.string().trim().min(1).max(150),
  code: z.string().trim().min(1).max(32),
  duration_years: z.number().int().min(1).default(3),
  is_active: z.boolean().optional().default(true),
});

const ayCreateSchema = z.object({
  university: z.string().uuid(),
  name: z.string().trim().min(1).max(64),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  is_current: z.boolean().optional().default(false),
  is_active: z.boolean().optional().default(true),
});

const semesterCreateSchema = z.object({
  academic_year: z.string().uuid(),
  name: z.string().trim().min(1).max(64),
  number: z.number().int().min(1),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  is_current: z.boolean().optional().default(false),
  is_active: z.boolean().optional().default(true),
});

const classCreateSchema = z.object({
  course: z.string().uuid(),
  semester: z.string().uuid(),
  name: z.string().trim().min(1).max(64),
  room_code: z.string().max(32).optional().default(""),
  is_active: z.boolean().optional().default(true),
});

export async function academicsRoutes(app: FastifyInstance) {
  // ---- Courses ----
  app.get("/courses/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as { department?: string };
    const univIds = getScopedUniversityIds(request.user!);
    const deptIds = getScopedDepartmentIds(request.user!);
    if (q.department && deptIds !== null && !deptIds.has(q.department)) {
      throw new PermissionDeniedError("Cannot view courses from another department.");
    }
    const where = {
      is_deleted: false,
      department: {
        is_deleted: false,
        ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
      },
      ...(q.department
        ? { department_id: q.department }
        : deptIds !== null
          ? { department_id: { in: Array.from(deptIds) } }
          : {}),
    };
    const [count, rows] = await Promise.all([
      prisma.course.count({ where }),
      prisma.course.findMany({
        where,
        include: { department: { select: { name: true } } },
        orderBy: { name: "asc" },
        skip,
        take,
      }),
    ]);
    return buildPaginatedResponse({
      count,
      results: rows.map((c) => ({
        id: c.id,
        department: c.department_id,
        department_name: c.department.name,
        name: c.name,
        code: c.code,
        duration_years: c.duration_years,
        is_active: c.is_active,
        created_at: c.created_at.toISOString(),
      })),
      page,
      pageSize,
      request,
    });
  });

  app.post("/courses/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const body = courseCreateSchema.parse(request.body);
    const dept = await prisma.department.findFirst({
      where: { id: body.department, is_deleted: false },
    });
    if (!dept) throw new NotFoundError("Department not found.");
    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(dept.university_id)) {
      throw new PermissionDeniedError("Cannot create course outside your assigned university.");
    }
    const deptIds = getScopedDepartmentIds(request.user!);
    if (deptIds !== null && !deptIds.has(dept.id)) {
      throw new PermissionDeniedError("Cannot create course outside your assigned department.");
    }
    const obj = await prisma.course.create({
      data: {
        department_id: dept.id,
        name: body.name.trim(),
        code: body.code.trim().toUpperCase(),
        duration_years: body.duration_years,
        is_active: body.is_active,
      },
      include: { department: { select: { name: true } } },
    });
    await recordAuditLog({
      actorId: request.user!.id,
      action: AuditAction.CREATE,
      entityType: "Course",
      entityId: obj.id,
      afterState: { code: obj.code, name: obj.name },
      request,
    });
    return reply.status(201).send({
      id: obj.id,
      department: obj.department_id,
      department_name: obj.department.name,
      name: obj.name,
      code: obj.code,
      duration_years: obj.duration_years,
      is_active: obj.is_active,
      created_at: obj.created_at.toISOString(),
    });
  });

  app.delete("/courses/:pk/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const { pk } = request.params as { pk: string };
    const univIds = getScopedUniversityIds(request.user!);
    const deptIds = getScopedDepartmentIds(request.user!);
    const existing = await prisma.course.findFirst({
      where: {
        id: pk,
        is_deleted: false,
        ...(univIds !== null ? { department: { university_id: { in: Array.from(univIds) } } } : {}),
        ...(deptIds !== null ? { department_id: { in: Array.from(deptIds) } } : {}),
      },
    });
    if (!existing) throw new NotFoundError("Course not found.");
    await prisma.course.update({
      where: { id: existing.id },
      data: { is_deleted: true, deleted_at: new Date(), deleted_by_id: request.user!.id },
    });
    return reply.status(204).send();
  });

  // ---- Academic Years ----
  app.get("/academic-years/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const univIds = getScopedUniversityIds(request.user!);
    const where = {
      is_deleted: false,
      ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
    };
    const [count, rows] = await Promise.all([
      prisma.academicYear.count({ where }),
      prisma.academicYear.findMany({ where, orderBy: { start_date: "desc" }, skip, take }),
    ]);
    return buildPaginatedResponse({
      count,
      results: rows.map((ay) => ({
        id: ay.id,
        university: ay.university_id,
        name: ay.name,
        start_date: ay.start_date,
        end_date: ay.end_date,
        is_current: ay.is_current,
        is_active: ay.is_active,
        created_at: ay.created_at.toISOString(),
      })),
      page,
      pageSize,
      request,
    });
  });

  app.post("/academic-years/", { preHandler: [requireUniversityAdmin] }, async (request, reply) => {
    const body = ayCreateSchema.parse(request.body);
    if (!isValidCalendarDate(body.start_date) || !isValidCalendarDate(body.end_date)) {
      throw new ValidationError("Start and end dates must be valid calendar dates.");
    }
    if (body.end_date <= body.start_date) {
      throw new ValidationError({ end_date: "End date must be after start date." });
    }
    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(body.university)) {
      throw new PermissionDeniedError("Cannot create academic year outside your assigned university.");
    }
    const univ = await prisma.university.findFirst({
      where: { id: body.university, is_deleted: false },
    });
    if (!univ) throw new NotFoundError("University not found.");
    const obj = await prisma.$transaction(async (tx) => {
      if (body.is_current) {
        await tx.academicYear.updateMany({
          where: { university_id: body.university, is_current: true, is_deleted: false },
          data: { is_current: false },
        });
      }
      const created = await tx.academicYear.create({
        data: {
          university_id: body.university,
          name: body.name.trim(),
          start_date: body.start_date,
          end_date: body.end_date,
          is_current: body.is_current,
          is_active: body.is_active,
        },
      });
      await recordAuditLog({
        actorId: request.user!.id,
        action: AuditAction.CREATE,
        entityType: "AcademicYear",
        entityId: created.id,
        afterState: { name: created.name },
        request,
        tx,
      });
      return created;
    });
    return reply.status(201).send({
      id: obj.id,
      university: obj.university_id,
      name: obj.name,
      start_date: obj.start_date,
      end_date: obj.end_date,
      is_current: obj.is_current,
      is_active: obj.is_active,
      created_at: obj.created_at.toISOString(),
    });
  });

  // ---- Semesters ----
  app.get("/semesters/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as { academic_year?: string };
    const univIds = getScopedUniversityIds(request.user!);
    const where = {
      is_deleted: false,
      ...(univIds !== null
        ? { academic_year: { university_id: { in: Array.from(univIds) } } }
        : {}),
      ...(q.academic_year ? { academic_year_id: q.academic_year } : {}),
    };
    const [count, rows] = await Promise.all([
      prisma.semester.count({ where }),
      prisma.semester.findMany({
        where,
        include: { academic_year: { select: { name: true, start_date: true } } },
        orderBy: [{ academic_year: { start_date: "asc" } }, { number: "asc" }],
        skip,
        take,
      }),
    ]);
    return buildPaginatedResponse({
      count,
      results: rows.map((s) => ({
        id: s.id,
        academic_year: s.academic_year_id,
        academic_year_name: s.academic_year.name,
        name: s.name,
        number: s.number,
        start_date: s.start_date,
        end_date: s.end_date,
        is_current: s.is_current,
        is_active: s.is_active,
        created_at: s.created_at.toISOString(),
      })),
      page,
      pageSize,
      request,
    });
  });

  app.post("/semesters/", { preHandler: [requireUniversityAdmin] }, async (request, reply) => {
    const body = semesterCreateSchema.parse(request.body);
    if (!isValidCalendarDate(body.start_date) || !isValidCalendarDate(body.end_date)) {
      throw new ValidationError("Start and end dates must be valid calendar dates.");
    }
    if (body.end_date <= body.start_date) {
      throw new ValidationError({ end_date: "End date must be after start date." });
    }
    const ay = await prisma.academicYear.findFirst({
      where: { id: body.academic_year, is_deleted: false },
    });
    if (!ay) throw new NotFoundError("Academic year not found.");
    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(ay.university_id)) {
      throw new PermissionDeniedError("Cannot create semester outside your assigned university.");
    }
    if (body.start_date < ay.start_date || body.end_date > ay.end_date) {
      throw new ValidationError(
        "Semester dates must fall within the parent Academic Year boundaries."
      );
    }
    const obj = await prisma.$transaction(async (tx) => {
      if (body.is_current) {
        await tx.semester.updateMany({
          where: {
            academic_year: { university_id: ay.university_id },
            is_current: true,
            is_deleted: false,
          },
          data: { is_current: false },
        });
      }
      const created = await tx.semester.create({
        data: {
          academic_year_id: ay.id,
          name: body.name.trim(),
          number: body.number,
          start_date: body.start_date,
          end_date: body.end_date,
          is_current: body.is_current,
          is_active: body.is_active,
        },
        include: { academic_year: { select: { name: true } } },
      });
      await recordAuditLog({
        actorId: request.user!.id,
        universityId: ay.university_id,
        action: AuditAction.CREATE,
        entityType: "Semester",
        entityId: created.id,
        afterState: { name: created.name, number: created.number, is_current: created.is_current },
        request,
        tx,
      });
      return created;
    });
    return reply.status(201).send({
      id: obj.id,
      academic_year: obj.academic_year_id,
      academic_year_name: obj.academic_year.name,
      name: obj.name,
      number: obj.number,
      start_date: obj.start_date,
      end_date: obj.end_date,
      is_current: obj.is_current,
      is_active: obj.is_active,
      created_at: obj.created_at.toISOString(),
    });
  });

  // ---- Class Sections ----
  app.get("/classes/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as { semester?: string; course?: string };
    const roles = getUserRoles(request.user!);
    const univIds = getScopedUniversityIds(request.user!);
    const deptIds = getScopedDepartmentIds(request.user!);
    const where: Record<string, unknown> = {
      is_deleted: false,
      course: {
        is_deleted: false,
        department: {
          is_deleted: false,
          ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
        },
        ...(deptIds !== null ? { department_id: { in: Array.from(deptIds) } } : {}),
      },
      ...(q.semester ? { semester_id: q.semester } : {}),
      ...(q.course ? { course_id: q.course } : {}),
    };
    if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
      where.staff_assignments = {
        some: {
          staff: { user_id: request.user!.id, is_deleted: false, is_active: true },
          is_active: true,
          is_deleted: false,
        },
      };
    }
    const [count, rows] = await Promise.all([
      prisma.classSection.count({ where }),
      prisma.classSection.findMany({
        where,
        include: {
          course: { select: { name: true, code: true, department_id: true } },
          semester: { select: { name: true, academic_year_id: true } },
        },
        orderBy: [{ course: { code: "asc" } }, { name: "asc" }],
        skip,
        take,
      }),
    ]);
    return buildPaginatedResponse({
      count,
      results: rows.map((cls) => ({
        id: cls.id,
        course: cls.course_id,
        course_name: cls.course.name,
        course_code: cls.course.code,
        department_id: cls.course.department_id,
        semester: cls.semester_id,
        semester_name: cls.semester.name,
        academic_year_id: cls.semester.academic_year_id,
        name: cls.name,
        room_code: cls.room_code,
        is_active: cls.is_active,
        created_at: cls.created_at.toISOString(),
      })),
      page,
      pageSize,
      request,
    });
  });

  app.post("/classes/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const body = classCreateSchema.parse(request.body);
    const [course, semester] = await Promise.all([
      prisma.course.findFirst({
        where: { id: body.course, is_deleted: false },
        include: { department: true },
      }),
      prisma.semester.findFirst({
        where: { id: body.semester, is_deleted: false },
        include: { academic_year: true },
      }),
    ]);
    if (!course) throw new NotFoundError("Course not found.");
    if (!semester) throw new NotFoundError("Semester not found.");
    if (course.department.university_id !== semester.academic_year.university_id) {
      throw new ValidationError("Course and Semester must belong to the same University.");
    }
    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(course.department.university_id)) {
      throw new PermissionDeniedError("Cannot create class outside your assigned university.");
    }
    const deptIds = getScopedDepartmentIds(request.user!);
    if (deptIds !== null && !deptIds.has(course.department_id)) {
      throw new PermissionDeniedError("Cannot create class outside your assigned department.");
    }

    const obj = await prisma.classSection.create({
      data: {
        course_id: course.id,
        semester_id: semester.id,
        name: body.name.trim(),
        room_code: body.room_code,
        is_active: body.is_active,
      },
      include: {
        course: { select: { name: true, code: true, department_id: true } },
        semester: { select: { name: true, academic_year_id: true } },
      },
    });
    await recordAuditLog({
      actorId: request.user!.id,
      action: AuditAction.CREATE,
      entityType: "ClassSection",
      entityId: obj.id,
      afterState: { name: obj.name, course: course.code },
      request,
    });
    return reply.status(201).send({
      id: obj.id,
      course: obj.course_id,
      course_name: obj.course.name,
      course_code: obj.course.code,
      department_id: obj.course.department_id,
      semester: obj.semester_id,
      semester_name: obj.semester.name,
      academic_year_id: obj.semester.academic_year_id,
      name: obj.name,
      room_code: obj.room_code,
      is_active: obj.is_active,
      created_at: obj.created_at.toISOString(),
    });
  });

  app.delete("/classes/:pk/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const { pk } = request.params as { pk: string };
    const univIds = getScopedUniversityIds(request.user!);
    const deptIds = getScopedDepartmentIds(request.user!);
    const existing = await prisma.classSection.findFirst({
      where: {
        id: pk,
        is_deleted: false,
        course: {
          ...(univIds !== null ? { department: { university_id: { in: Array.from(univIds) } } } : {}),
          ...(deptIds !== null ? { department_id: { in: Array.from(deptIds) } } : {}),
        },
      },
      include: { course: { include: { department: true } } },
    });
    if (!existing) throw new NotFoundError("Class section not found.");
    await prisma.classSection.update({
      where: { id: existing.id },
      data: { is_deleted: true, deleted_at: new Date(), deleted_by_id: request.user!.id },
    });
    await recordAuditLog({
      actorId: request.user!.id,
      universityId: existing.course.department.university_id,
      action: AuditAction.DELETE,
      entityType: "ClassSection",
      entityId: existing.id,
      request,
    });
    return reply.status(204).send();
  });
}
