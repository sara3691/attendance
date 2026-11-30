import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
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

const studentCreateSchema = z.object({
  department: z.string().uuid(),
  registration_number: z.string().min(1).max(64),
  full_name: z.string().min(1).max(150),
  class_section: z.string().uuid(),
  date_of_birth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  email: z.string().email().or(z.literal("")).optional().default(""),
  phone: z.string().max(32).optional().default(""),
  guardian_name: z.string().max(150).optional().default(""),
  roll_number: z.string().max(32).optional().default(""),
});

const promoteSchema = z.object({
  source_enrollment_ids: z.array(z.string().uuid()).min(1),
  target_class_section: z.string().uuid(),
});

function serializeEnrollment(e: {
  id: string;
  student_id: string;
  academic_year_id: string;
  semester_id: string;
  course_id: string;
  class_section_id: string;
  roll_number: string;
  status: string;
  enrolled_at: Date;
  student: { registration_number: string; full_name: string };
  academic_year: { name: string };
  semester: { name: string };
  course: { code: string };
  class_section: { name: string };
}) {
  return {
    id: e.id,
    student: e.student_id,
    student_registration_number: e.student.registration_number,
    student_full_name: e.student.full_name,
    academic_year: e.academic_year_id,
    academic_year_name: e.academic_year.name,
    semester: e.semester_id,
    semester_name: e.semester.name,
    course: e.course_id,
    course_code: e.course.code,
    class_section: e.class_section_id,
    class_section_name: e.class_section.name,
    roll_number: e.roll_number,
    status: e.status,
    enrolled_at: e.enrolled_at.toISOString(),
  };
}

function buildStudentWhere(
  user: NonNullable<import("fastify").FastifyRequest["user"]>,
  q: { department?: string; class_section?: string; search?: string }
): Prisma.StudentWhereInput {
  const roles = getUserRoles(user);
  const base: Prisma.StudentWhereInput = { is_deleted: false };
  if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
    base.enrollments = {
      some: {
        is_deleted: false,
        class_section: {
          staff_assignments: {
            some: {
              staff: { user_id: user.id },
              is_active: true,
              is_deleted: false,
            },
          },
        },
      },
    };
  } else {
    const univIds = getScopedUniversityIds(user);
    if (univIds !== null) base.university_id = { in: Array.from(univIds) };
    const deptIds = getScopedDepartmentIds(user);
    if (deptIds !== null) base.department_id = { in: Array.from(deptIds) };
  }

  if (q.department) base.department_id = q.department;
  if (q.class_section) {
    base.enrollments = {
      ...(base.enrollments as Prisma.StudentEnrollmentListRelationFilter | undefined),
      some: {
        ...(base.enrollments?.some || {}),
        class_section_id: q.class_section,
        is_deleted: false,
      },
    };
  }
  if (q.search?.trim()) {
    const term = q.search.trim();
    base.OR = [
      { registration_number: { contains: term } },
      { full_name: { contains: term } },
    ];
  }
  return base;
}

const studentInclude = {
  department: { select: { name: true } },
  enrollments: {
    where: { is_deleted: false },
    include: {
      student: { select: { registration_number: true, full_name: true } },
      academic_year: { select: { name: true } },
      semester: { select: { name: true } },
      course: { select: { code: true } },
      class_section: { select: { name: true } },
    },
  },
} satisfies Prisma.StudentInclude;

type StudentWithIncludes = Prisma.StudentGetPayload<{ include: typeof studentInclude }>;

function serializeStudent(s: StudentWithIncludes) {
  return {
    id: s.id,
    university: s.university_id,
    department: s.department_id,
    department_name: s.department.name,
    registration_number: s.registration_number,
    full_name: s.full_name,
    date_of_birth: s.date_of_birth,
    email: s.email,
    phone: s.phone,
    guardian_name: s.guardian_name,
    metadata: s.metadata,
    is_active: s.is_active,
    enrollments: s.enrollments.map(serializeEnrollment),
    created_at: s.created_at.toISOString(),
  };
}

export async function studentsRoutes(app: FastifyInstance) {
  app.get("/enrollments/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as { class_section?: string; status?: string };
    const univIds = getScopedUniversityIds(request.user!);
    const deptIds = getScopedDepartmentIds(request.user!);

    const where: Prisma.StudentEnrollmentWhereInput = {
      is_deleted: false,
      student: {
        ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
        ...(deptIds !== null ? { department_id: { in: Array.from(deptIds) } } : {}),
      },
      ...(q.class_section ? { class_section_id: q.class_section } : {}),
      ...(q.status ? { status: q.status } : {}),
    };

    const [count, rows] = await Promise.all([
      prisma.studentEnrollment.count({ where }),
      prisma.studentEnrollment.findMany({
        where,
        include: {
          student: { select: { registration_number: true, full_name: true } },
          academic_year: { select: { name: true } },
          semester: { select: { name: true } },
          course: { select: { code: true } },
          class_section: { select: { name: true } },
        },
        orderBy: [{ roll_number: "asc" }, { student: { registration_number: "asc" } }],
        skip,
        take,
      }),
    ]);

    return buildPaginatedResponse({
      count,
      results: rows.map(serializeEnrollment),
      page,
      pageSize,
      request,
    });
  });

  app.get("/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as { department?: string; class_section?: string; search?: string };
    const where = buildStudentWhere(request.user!, q);
    const [count, rows] = await Promise.all([
      prisma.student.count({ where }),
      prisma.student.findMany({
        where,
        include: studentInclude,
        orderBy: { registration_number: "asc" },
        skip,
        take,
      }),
    ]);
    return buildPaginatedResponse({
      count,
      results: rows.map(serializeStudent),
      page,
      pageSize,
      request,
    });
  });

  app.post("/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const body = studentCreateSchema.parse(request.body);
    const [department, classSection] = await Promise.all([
      prisma.department.findFirst({ where: { id: body.department, is_deleted: false } }),
      prisma.classSection.findFirst({
        where: { id: body.class_section, is_deleted: false },
        include: { course: true, semester: true },
      }),
    ]);
    if (!department) throw new NotFoundError("Department not found.");
    if (!classSection) throw new NotFoundError("Class section not found.");

    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(department.university_id)) {
      throw new PermissionDeniedError("Cannot create students in another university.");
    }
    const deptIds = getScopedDepartmentIds(request.user!);
    if (deptIds !== null && !deptIds.has(department.id)) {
      throw new PermissionDeniedError("Cannot create students in another department.");
    }
    if (classSection.course.department_id !== department.id) {
      throw new ValidationError({
        class_section: "Selected class section does not belong to the specified department.",
      });
    }

    const regNo = body.registration_number.trim().toUpperCase();
    const existingReg = await prisma.student.findFirst({
      where: { university_id: department.university_id, registration_number: regNo, is_deleted: false },
    });
    if (existingReg) {
      throw new ValidationError({
        registration_number: `Student with registration number '${regNo}' already exists in this university.`,
      });
    }

    const created = await prisma.$transaction(async (tx) => {
      const student = await tx.student.create({
        data: {
          university_id: department.university_id,
          department_id: department.id,
          registration_number: regNo,
          full_name: body.full_name.trim(),
          date_of_birth: body.date_of_birth ?? null,
          email: body.email.trim(),
          phone: body.phone.trim(),
          guardian_name: body.guardian_name.trim(),
          metadata: {},
        },
      });
      const enrollment = await tx.studentEnrollment.create({
        data: {
          student_id: student.id,
          academic_year_id: classSection.semester.academic_year_id,
          semester_id: classSection.semester_id,
          course_id: classSection.course_id,
          class_section_id: classSection.id,
          roll_number: body.roll_number.trim(),
          status: "ACTIVE",
        },
      });
      await recordAuditLog({
        actorId: request.user!.id,
        action: AuditAction.CREATE,
        entityType: "Student",
        entityId: student.id,
        afterState: {
          registration_number: student.registration_number,
          enrollment_id: enrollment.id,
          class_section_id: classSection.id,
        },
        request,
        tx,
      });
      return tx.student.findUniqueOrThrow({ where: { id: student.id }, include: studentInclude });
    });

    return reply.status(201).send(serializeStudent(created));
  });

  app.get("/:pk/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { pk } = request.params as { pk: string };
    const where = buildStudentWhere(request.user!, {});
    const student = await prisma.student.findFirst({
      where: { ...where, id: pk },
      include: studentInclude,
    });
    if (!student) throw new NotFoundError("Student not found.");
    return serializeStudent(student);
  });

  app.delete("/:pk/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const { pk } = request.params as { pk: string };
    const where = buildStudentWhere(request.user!, {});
    const student = await prisma.student.findFirst({ where: { ...where, id: pk } });
    if (!student) throw new NotFoundError("Student not found.");
    await prisma.student.update({
      where: { id: student.id },
      data: { is_deleted: true, deleted_at: new Date(), deleted_by_id: request.user!.id },
    });
    await recordAuditLog({
      actorId: request.user!.id,
      action: AuditAction.DELETE,
      entityType: "Student",
      entityId: student.id,
      request,
    });
    return reply.status(204).send();
  });

  app.get("/:pk/enrollments/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { pk } = request.params as { pk: string };
    const where = buildStudentWhere(request.user!, {});
    const student = await prisma.student.findFirst({
      where: { ...where, id: pk },
      include: studentInclude,
    });
    if (!student) throw new NotFoundError("Student not found.");
    return student.enrollments.map(serializeEnrollment);
  });

  app.post("/promote/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const body = promoteSchema.parse(request.body);
    const targetClass = await prisma.classSection.findFirst({
      where: { id: body.target_class_section, is_deleted: false },
      include: { course: { include: { department: true } }, semester: true },
    });
    if (!targetClass) throw new NotFoundError("Target class section not found.");

    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(targetClass.course.department.university_id)) {
      throw new PermissionDeniedError("Cannot promote students into another university.");
    }
    const deptIds = getScopedDepartmentIds(request.user!);
    if (deptIds !== null && !deptIds.has(targetClass.course.department_id)) {
      throw new PermissionDeniedError("Cannot promote students into another department.");
    }

    const uniqueSourceIds = Array.from(new Set(body.source_enrollment_ids));

    const created = await prisma.$transaction(async (tx) => {
      const sources = await tx.studentEnrollment.findMany({
        where: { id: { in: uniqueSourceIds }, is_deleted: false },
        include: { student: true },
      });
      if (sources.length !== uniqueSourceIds.length) {
        throw new ValidationError("One or more source enrollments were not found.");
      }

      const targetSemId = targetClass.semester_id;
      const targetYearId = targetClass.semester.academic_year_id;
      const targetCourseId = targetClass.course_id;
      const newList = [];

      for (const src of sources) {
        if (src.student.department_id !== targetClass.course.department_id) {
          throw new ValidationError(
            `Student ${src.student.registration_number} belongs to a different department than the target class.`
          );
        }
        if (src.academic_year_id === targetYearId && src.semester_id === targetSemId) {
          throw new ValidationError(
            `Student ${src.student.registration_number} is already enrolled in the target academic year and semester.`
          );
        }
        const dup = await tx.studentEnrollment.findFirst({
          where: {
            student_id: src.student_id,
            academic_year_id: targetYearId,
            semester_id: targetSemId,
            is_deleted: false,
          },
        });
        if (dup) {
          throw new ValidationError(
            `Student ${src.student.registration_number} already has an enrollment in the target academic year and semester.`
          );
        }

        await tx.studentEnrollment.update({
          where: { id: src.id },
          data: { status: "PROMOTED" },
        });
        const newEnr = await tx.studentEnrollment.create({
          data: {
            student_id: src.student_id,
            academic_year_id: targetYearId,
            semester_id: targetSemId,
            course_id: targetCourseId,
            class_section_id: targetClass.id,
            roll_number: src.roll_number,
            status: "ACTIVE",
          },
          include: {
            student: { select: { registration_number: true, full_name: true } },
            academic_year: { select: { name: true } },
            semester: { select: { name: true } },
            course: { select: { code: true } },
            class_section: { select: { name: true } },
          },
        });
        newList.push(newEnr);
      }

      await recordAuditLog({
        actorId: request.user!.id,
        action: AuditAction.PROMOTE,
        entityType: "StudentEnrollment",
        entityId: targetClass.id,
        afterState: {
          promoted_count: newList.length,
          target_class_section_id: targetClass.id,
        },
        request,
        tx,
      });
      return newList;
    });

    return reply.status(201).send({
      promoted_count: created.length,
      enrollments: created.map(serializeEnrollment),
    });
  });
}
