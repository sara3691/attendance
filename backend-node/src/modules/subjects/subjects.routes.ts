import { Decimal } from "decimal.js";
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
  RoleChoices,
} from "../accounts/permissions.js";
import { AuditAction, recordAuditLog } from "../audit/audit.service.js";

const subjectCreateSchema = z.object({
  department: z.string().uuid(),
  course: z.string().uuid(),
  academic_year: z.string().uuid(),
  semester: z.string().uuid(),
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(150),
  subject_type: z.enum(["THEORY", "PRACTICAL", "CONFIGURABLE"]).default("THEORY"),
  max_internal_marks: z.union([z.string(), z.number()]).default("25.00"),
  is_active: z.boolean().optional().default(true),
});

const assignmentCreateSchema = z.object({
  staff: z.string().uuid(),
  class_section: z.string().uuid(),
  subject: z.string().uuid(),
  is_primary: z.boolean().optional().default(true),
  is_active: z.boolean().optional().default(true),
});

export async function subjectsRoutes(app: FastifyInstance) {
  app.get("/subjects/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as { semester?: string; course?: string };
    const roles = getUserRoles(request.user!);
    let where: Record<string, unknown> = { is_deleted: false };

    if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
      where.staff_assignments = {
        some: {
          staff: { user_id: request.user!.id },
          is_active: true,
          is_deleted: false,
        },
      };
    } else {
      const univIds = getScopedUniversityIds(request.user!);
      const deptIds = getScopedDepartmentIds(request.user!);
      if (univIds !== null) where.department = { university_id: { in: Array.from(univIds) } };
      if (deptIds !== null) where.department_id = { in: Array.from(deptIds) };
    }
    if (q.semester) where.semester_id = q.semester;
    if (q.course) where.course_id = q.course;

    const [count, rows] = await Promise.all([
      prisma.subject.count({ where }),
      prisma.subject.findMany({
        where,
        include: {
          department: { select: { name: true } },
          course: { select: { code: true } },
          semester: { select: { name: true } },
        },
        orderBy: { code: "asc" },
        skip,
        take,
      }),
    ]);

    return buildPaginatedResponse({
      count,
      results: rows.map((s) => ({
        id: s.id,
        department: s.department_id,
        department_name: s.department.name,
        course: s.course_id,
        course_code: s.course.code,
        academic_year: s.academic_year_id,
        semester: s.semester_id,
        semester_name: s.semester.name,
        code: s.code,
        name: s.name,
        subject_type: s.subject_type,
        max_internal_marks: s.max_internal_marks.toFixed(2),
        is_active: s.is_active,
        created_at: s.created_at.toISOString(),
      })),
      page,
      pageSize,
      request,
    });
  });

  app.post("/subjects/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const body = subjectCreateSchema.parse(request.body);
    const [dept, course, ay, sem] = await Promise.all([
      prisma.department.findFirst({ where: { id: body.department, is_deleted: false } }),
      prisma.course.findFirst({ where: { id: body.course, is_deleted: false } }),
      prisma.academicYear.findFirst({ where: { id: body.academic_year, is_deleted: false } }),
      prisma.semester.findFirst({ where: { id: body.semester, is_deleted: false } }),
    ]);
    if (!dept || !course || !ay || !sem) throw new NotFoundError("Academic hierarchy entity not found.");
    if (course.department_id !== dept.id) {
      throw new ValidationError({ course: "Course must belong to the selected department." });
    }
    if (sem.academic_year_id !== ay.id) {
      throw new ValidationError({ semester: "Semester must belong to the selected academic year." });
    }
    if (dept.university_id !== ay.university_id) {
      throw new ValidationError("Department and Academic Year must belong to the same university.");
    }

    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(dept.university_id)) {
      throw new PermissionDeniedError("Cannot create subject in another university.");
    }
    const deptIds = getScopedDepartmentIds(request.user!);
    if (deptIds !== null && !deptIds.has(dept.id)) {
      throw new PermissionDeniedError("Cannot create subject in another department.");
    }

    let parsedMaxInternal: Decimal;
    try {
      parsedMaxInternal = new Decimal(String(body.max_internal_marks));
      if (!parsedMaxInternal.isFinite() || parsedMaxInternal.lt(0)) {
        throw new Error("invalid");
      }
    } catch {
      throw new ValidationError({
        max_internal_marks: "max_internal_marks must be a non-negative finite number.",
      });
    }

    const obj = await prisma.subject.create({
      data: {
        department_id: dept.id,
        course_id: course.id,
        academic_year_id: ay.id,
        semester_id: sem.id,
        code: body.code.trim().toUpperCase(),
        name: body.name.trim(),
        subject_type: body.subject_type,
        max_internal_marks: parsedMaxInternal.toFixed(2),
        is_active: body.is_active,
      },
      include: {
        department: { select: { name: true } },
        course: { select: { code: true } },
        semester: { select: { name: true } },
      },
    });
    await recordAuditLog({
      actorId: request.user!.id,
      action: AuditAction.CREATE,
      entityType: "Subject",
      entityId: obj.id,
      afterState: { code: obj.code, name: obj.name },
      request,
    });
    return reply.status(201).send({
      id: obj.id,
      department: obj.department_id,
      department_name: obj.department.name,
      course: obj.course_id,
      course_code: obj.course.code,
      academic_year: obj.academic_year_id,
      semester: obj.semester_id,
      semester_name: obj.semester.name,
      code: obj.code,
      name: obj.name,
      subject_type: obj.subject_type,
      max_internal_marks: obj.max_internal_marks.toFixed(2),
      is_active: obj.is_active,
      created_at: obj.created_at.toISOString(),
    });
  });

  app.get("/staff-assignments/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as { class_section?: string };
    const roles = getUserRoles(request.user!);
    let where: Record<string, unknown> = { is_deleted: false };

    if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
      where.staff = { user_id: request.user!.id, is_deleted: false, is_active: true };
      where.is_active = true;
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
    }
    if (q.class_section) where.class_section_id = q.class_section;

    const [count, rows] = await Promise.all([
      prisma.staffSubjectAssignment.count({ where }),
      prisma.staffSubjectAssignment.findMany({
        where,
        include: {
          staff: { include: { user: { select: { full_name: true } } } },
          class_section: {
            include: { course: { select: { code: true } }, semester: { select: { name: true } } },
          },
          subject: { select: { code: true, name: true } },
        },
        orderBy: [{ class_section: { course: { code: "asc" } } }, { subject: { code: "asc" } }],
        skip,
        take,
      }),
    ]);

    return buildPaginatedResponse({
      count,
      results: rows.map((a) => ({
        id: a.id,
        staff: a.staff_id,
        staff_name: a.staff.user.full_name,
        staff_employee_code: a.staff.employee_code,
        class_section: a.class_section_id,
        class_section_label: `${a.class_section.course.code} ${a.class_section.name} (${a.class_section.semester.name})`,
        subject: a.subject_id,
        subject_code: a.subject.code,
        subject_name: a.subject.name,
        is_primary: a.is_primary,
        is_active: a.is_active,
        created_at: a.created_at.toISOString(),
      })),
      page,
      pageSize,
      request,
    });
  });

  app.post(
    "/staff-assignments/",
    { preHandler: [requireDepartmentAdminOrAbove] },
    async (request, reply) => {
      const body = assignmentCreateSchema.parse(request.body);
      const [staff, cls, subject] = await Promise.all([
        prisma.staffProfile.findFirst({ where: { id: body.staff, is_deleted: false, is_active: true } }),
        prisma.classSection.findFirst({
          where: { id: body.class_section, is_deleted: false },
          include: { course: { include: { department: true } }, semester: true },
        }),
        prisma.subject.findFirst({ where: { id: body.subject, is_deleted: false } }),
      ]);
      if (!staff || !cls || !subject) throw new NotFoundError("Staff, ClassSection, or Subject not found.");

      const univIds = getScopedUniversityIds(request.user!);
      if (univIds !== null && !univIds.has(cls.course.department.university_id)) {
        throw new PermissionDeniedError("Cannot assign staff to a class in another university.");
      }
      const deptIds = getScopedDepartmentIds(request.user!);
      if (deptIds !== null && !deptIds.has(cls.course.department_id)) {
        throw new PermissionDeniedError("Cannot assign staff to a class in another department.");
      }
      if (subject.course_id !== cls.course_id || subject.semester_id !== cls.semester_id) {
        throw new ValidationError({
          subject: "Subject must match the class section's course and semester.",
        });
      }
      if (staff.university_id !== cls.course.department.university_id) {
        throw new ValidationError({
          staff: "Staff member must belong to the same university as the class.",
        });
      }

      const obj = await prisma.staffSubjectAssignment.create({
        data: {
          staff_id: staff.id,
          class_section_id: cls.id,
          subject_id: subject.id,
          is_primary: body.is_primary,
          is_active: body.is_active,
          assigned_by_id: request.user!.id,
        },
        include: {
          staff: { include: { user: { select: { full_name: true } } } },
          class_section: {
            include: { course: { select: { code: true } }, semester: { select: { name: true } } },
          },
          subject: { select: { code: true, name: true } },
        },
      });
      await recordAuditLog({
        actorId: request.user!.id,
        action: AuditAction.CREATE,
        entityType: "StaffSubjectAssignment",
        entityId: obj.id,
        afterState: {
          staff_id: obj.staff_id,
          class_section_id: obj.class_section_id,
          subject_id: obj.subject_id,
        },
        request,
      });
      return reply.status(201).send({
        id: obj.id,
        staff: obj.staff_id,
        staff_name: obj.staff.user.full_name,
        staff_employee_code: obj.staff.employee_code,
        class_section: obj.class_section_id,
        class_section_label: `${obj.class_section.course.code} ${obj.class_section.name} (${obj.class_section.semester.name})`,
        subject: obj.subject_id,
        subject_code: obj.subject.code,
        subject_name: obj.subject.name,
        is_primary: obj.is_primary,
        is_active: obj.is_active,
        created_at: obj.created_at.toISOString(),
      });
    }
  );
}
