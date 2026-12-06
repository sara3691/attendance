import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { isValidCalendarDate } from "../../common/timezone.js";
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
import { NotificationCategory, notifyUser } from "../notifications/notifications.service.js";

const studentCreateSchema = z.object({
  department: z.string().uuid().optional(),
  registration_number: z.string().trim().min(1).max(64),
  full_name: z.string().trim().min(1).max(150),
  class_section: z.string().uuid(),
  date_of_birth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  email: z.string().trim().email().or(z.literal("")).optional().default(""),
  phone: z.string().trim().max(32).optional().default(""),
  guardian_name: z.string().trim().max(150).optional().default(""),
  roll_number: z.string().trim().max(32).optional().default(""),
  metadata: z.record(z.unknown()).optional().default({}),
});

const studentUpdateSchema = z.object({
  full_name: z.string().trim().min(1).max(150).optional(),
  date_of_birth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  email: z.string().trim().email().or(z.literal("")).optional(),
  phone: z.string().trim().max(32).optional(),
  guardian_name: z.string().trim().max(150).optional(),
  metadata: z.record(z.unknown()).optional(),
  is_active: z.boolean().optional(),
});

const customFieldCreateSchema = z.object({
  department: z.string().uuid().optional(),
  label: z.string().trim().min(1).max(80),
  field_type: z
    .enum(["TEXT", "NUMBER", "DATE", "EMAIL", "PHONE", "TEXTAREA", "SELECT", "BOOLEAN"])
    .default("TEXT"),
  options: z.array(z.string().trim().min(1)).optional().default([]),
  placeholder: z.string().trim().max(120).optional().default(""),
  is_required: z.boolean().optional().default(false),
});

const promoteSchema = z.object({
  source_enrollment_ids: z.array(z.string().uuid()).min(1),
  target_class_section: z.string().uuid(),
});

const enrollmentRequestCreateSchema = z.object({
  class_section: z.string().uuid(),
  registration_number: z.string().trim().min(1).max(64),
  full_name: z.string().trim().min(1).max(150),
  roll_number: z.string().trim().max(32).optional().default(""),
  email: z.string().trim().email().or(z.literal("")).optional().default(""),
  phone: z.string().trim().max(32).optional().default(""),
  date_of_birth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  guardian_name: z.string().trim().max(150).optional().default(""),
  reason: z.string().trim().min(3).max(500),
});

const enrollmentRequestReviewSchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
  review_remarks: z.string().trim().max(255).optional().default(""),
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
    const staffProfileFilter = {
      staff: { user_id: user.id, is_deleted: false, is_active: true },
      is_active: true,
      is_deleted: false,
    };
    base.enrollments = {
      some: {
        is_deleted: false,
        ...(q.class_section ? { class_section_id: q.class_section } : {}),
        class_section: {
          staff_assignments: { some: staffProfileFilter },
        },
      },
    };
  } else {
    const univIds = getScopedUniversityIds(user);
    if (univIds !== null) base.university_id = { in: Array.from(univIds) };
    const deptIds = getScopedDepartmentIds(user);
    if (q.department && deptIds !== null && !deptIds.has(q.department)) {
      throw new PermissionDeniedError("Cannot view students from another department.");
    }
    if (q.department) base.department_id = q.department;
    else if (deptIds !== null) base.department_id = { in: Array.from(deptIds) };

    if (q.class_section) {
      base.enrollments = {
        some: { class_section_id: q.class_section, is_deleted: false },
      };
    }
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

function serializeCustomField(f: {
  id: string;
  university_id: string;
  department_id: string;
  field_key: string;
  label: string;
  field_type: string;
  options: Prisma.JsonValue;
  placeholder: string;
  is_required: boolean;
  sort_order: number;
  is_active: boolean;
  created_at: Date;
}) {
  return {
    id: f.id,
    university: f.university_id,
    department: f.department_id,
    field_key: f.field_key,
    label: f.label,
    field_type: f.field_type,
    options: Array.isArray(f.options) ? (f.options as string[]) : [],
    placeholder: f.placeholder,
    is_required: f.is_required,
    sort_order: f.sort_order,
    is_active: f.is_active,
    created_at: f.created_at.toISOString(),
  };
}

async function resolveTargetDepartmentForUser(
  user: NonNullable<import("fastify").FastifyRequest["user"]>,
  explicitDeptId?: string
) {
  const univIds = getScopedUniversityIds(user);
  const deptIds = getScopedDepartmentIds(user);

  if (explicitDeptId) {
    const dept = await prisma.department.findFirst({
      where: { id: explicitDeptId, is_deleted: false },
    });
    if (!dept) throw new NotFoundError("Department not found.");
    if (univIds !== null && !univIds.has(dept.university_id)) {
      throw new PermissionDeniedError("Cannot access another university's department.");
    }
    if (deptIds !== null && !deptIds.has(dept.id)) {
      throw new PermissionDeniedError("Cannot access another department.");
    }
    return dept;
  }

  const dept = await prisma.department.findFirst({
    where: {
      is_deleted: false,
      ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
      ...(deptIds !== null ? { id: { in: Array.from(deptIds) } } : {}),
    },
    orderBy: { created_at: "asc" },
  });
  if (!dept) throw new NotFoundError("No active department found.");
  return dept;
}

async function validateAndNormalizeCustomMetadata(
  departmentId: string,
  rawMeta: Record<string, unknown> | undefined
): Promise<Record<string, unknown>> {
  const clean: Record<string, unknown> = { ...(rawMeta ?? {}) };
  const defs = await prisma.studentFieldDefinition.findMany({
    where: { department_id: departmentId, is_active: true },
    orderBy: [{ sort_order: "asc" }, { created_at: "asc" }],
  });

  for (const def of defs) {
    const val = clean[def.field_key];
    const isEmpty =
      val === undefined || val === null || (typeof val === "string" && val.trim() === "");

    if (def.is_required) {
      if (def.field_type === "BOOLEAN") {
        if (val !== true && val !== "true") {
          throw new ValidationError({
            [def.field_key]: `${def.label} is required.`,
          });
        }
      } else if (isEmpty) {
        throw new ValidationError({
          [def.field_key]: `${def.label} is required.`,
        });
      }
    }

    if (isEmpty) continue;

    if (def.field_type === "NUMBER" && Number.isNaN(Number(val))) {
      throw new ValidationError({
        [def.field_key]: `${def.label} must be a valid number.`,
      });
    }
    if (def.field_type === "DATE" && !isValidCalendarDate(String(val))) {
      throw new ValidationError({
        [def.field_key]: `${def.label} must be a valid YYYY-MM-DD date.`,
      });
    }
    if (def.field_type === "SELECT" && Array.isArray(def.options) && def.options.length > 0) {
      const allowed = new Set((def.options as string[]).map(String));
      if (!allowed.has(String(val))) {
        throw new ValidationError({
          [def.field_key]: `${def.label} must match one of the configured options.`,
        });
      }
    }
    if (def.field_type === "BOOLEAN") {
      clean[def.field_key] = val === true || val === "true";
    }
  }
  return clean;
}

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
    qr_token: s.qr_token,
    qr_payload: `PUCS:STU:${s.qr_token}`,
    is_active: s.is_active,
    enrollments: s.enrollments.map(serializeEnrollment),
    created_at: s.created_at.toISOString(),
  };
}

export async function studentsRoutes(app: FastifyInstance) {
  app.get("/enrollments/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as { class_section?: string; status?: string };
    const roles = getUserRoles(request.user!);
    const univIds = getScopedUniversityIds(request.user!);
    const deptIds = getScopedDepartmentIds(request.user!);

    const where: Prisma.StudentEnrollmentWhereInput = {
      is_deleted: false,
      student: {
        is_deleted: false,
        ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
        ...(deptIds !== null ? { department_id: { in: Array.from(deptIds) } } : {}),
      },
      ...(q.class_section ? { class_section_id: q.class_section } : {}),
      ...(q.status ? { status: q.status } : {}),
    };
    if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
      where.class_section = {
        staff_assignments: {
          some: {
            staff: { user_id: request.user!.id, is_deleted: false, is_active: true },
            is_active: true,
            is_deleted: false,
          },
        },
      };
    }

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

  // ---- Staff Student Enrollment Requests ----
  app.get("/enrollment-requests/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as { status?: string };
    const roles = getUserRoles(request.user!);
    const univIds = getScopedUniversityIds(request.user!);
    const deptIds = getScopedDepartmentIds(request.user!);

    const where: Prisma.StudentEnrollmentRequestWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)
        ? { requested_by_user_id: request.user!.id }
        : {
            ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
            ...(deptIds !== null ? { department_id: { in: Array.from(deptIds) } } : {}),
          }),
    };

    const [count, rows] = await Promise.all([
      prisma.studentEnrollmentRequest.count({ where }),
      prisma.studentEnrollmentRequest.findMany({
        where,
        include: {
          class_section: { include: { course: { select: { code: true } }, semester: { select: { name: true } } } },
          requested_by_user: { select: { full_name: true } },
          reviewed_by: { select: { full_name: true } },
        },
        orderBy: [{ status: "asc" }, { created_at: "desc" }],
        skip,
        take,
      }),
    ]);

    return buildPaginatedResponse({
      count,
      results: rows.map((r) => ({
        id: r.id,
        university: r.university_id,
        department: r.department_id,
        class_section: r.class_section_id,
        class_section_label: `${r.class_section.course.code} ${r.class_section.name} (${r.class_section.semester.name})`,
        requested_by_name: r.requested_by_user.full_name,
        registration_number: r.registration_number,
        full_name: r.full_name,
        roll_number: r.roll_number,
        email: r.email,
        phone: r.phone,
        date_of_birth: r.date_of_birth,
        guardian_name: r.guardian_name,
        reason: r.reason,
        status: r.status,
        reviewed_by_name: r.reviewed_by?.full_name ?? null,
        reviewed_at: r.reviewed_at?.toISOString() ?? null,
        review_remarks: r.review_remarks,
        created_enrollment_id: r.created_enrollment_id,
        created_at: r.created_at.toISOString(),
      })),
      page,
      pageSize,
      request,
    });
  });

  app.post("/enrollment-requests/", { preHandler: [requireTeachingStaffOrAbove] }, async (request, reply) => {
    const body = enrollmentRequestCreateSchema.parse(request.body);
    if (body.date_of_birth && !isValidCalendarDate(body.date_of_birth)) {
      throw new ValidationError({ date_of_birth: "Invalid calendar date of birth." });
    }
    const cls = await prisma.classSection.findFirst({
      where: { id: body.class_section, is_deleted: false },
      include: { course: { include: { department: true } }, semester: true },
    });
    if (!cls) throw new NotFoundError("Class section not found.");

    const roles = getUserRoles(request.user!);
    const staffProfile = await prisma.staffProfile.findFirst({
      where: { user_id: request.user!.id, is_deleted: false, is_active: true },
    });

    if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
      if (!staffProfile) {
        throw new PermissionDeniedError("No active staff profile found.");
      }
      const assigned = await prisma.staffSubjectAssignment.findFirst({
        where: {
          staff_id: staffProfile.id,
          class_section_id: cls.id,
          is_active: true,
          is_deleted: false,
        },
      });
      if (!assigned) {
        throw new PermissionDeniedError(
          "You can only request student enrollments for classes you are assigned to teach."
        );
      }
    } else {
      const univIds = getScopedUniversityIds(request.user!);
      if (univIds !== null && !univIds.has(cls.course.department.university_id)) {
        throw new PermissionDeniedError("Cannot request enrollment outside your university.");
      }
      const deptIds = getScopedDepartmentIds(request.user!);
      if (deptIds !== null && !deptIds.has(cls.course.department_id)) {
        throw new PermissionDeniedError("Cannot request enrollment outside your department.");
      }
    }

    const regNo = body.registration_number.toUpperCase();
    const existingStudent = await prisma.student.findFirst({
      where: {
        university_id: cls.course.department.university_id,
        registration_number: regNo,
        is_deleted: false,
      },
    });
    if (existingStudent) {
      const dupEnrollment = await prisma.studentEnrollment.findFirst({
        where: {
          student_id: existingStudent.id,
          academic_year_id: cls.semester.academic_year_id,
          semester_id: cls.semester_id,
          is_deleted: false,
        },
      });
      if (dupEnrollment) {
        throw new ValidationError({
          registration_number: `Student ${regNo} already has an enrollment for this academic year and semester.`,
        });
      }
    }

    const dupPending = await prisma.studentEnrollmentRequest.findFirst({
      where: {
        class_section_id: cls.id,
        registration_number: regNo,
        status: "PENDING",
      },
    });
    if (dupPending) {
      throw new ValidationError("A pending enrollment request for this registration number and class already exists.");
    }

    const reqObj = await prisma.$transaction(async (tx) => {
      const created = await tx.studentEnrollmentRequest.create({
        data: {
          university_id: cls.course.department.university_id,
          department_id: cls.course.department_id,
          class_section_id: cls.id,
          requested_by_user_id: request.user!.id,
          requested_by_staff_id: staffProfile?.id ?? null,
          registration_number: regNo,
          full_name: body.full_name,
          roll_number: body.roll_number,
          email: body.email,
          phone: body.phone,
          date_of_birth: body.date_of_birth ?? null,
          guardian_name: body.guardian_name,
          reason: body.reason,
          status: "PENDING",
        },
        include: {
          class_section: { include: { course: { select: { code: true } }, semester: { select: { name: true } } } },
          requested_by_user: { select: { full_name: true } },
        },
      });
      await recordAuditLog({
        actorId: request.user!.id,
        universityId: cls.course.department.university_id,
        action: AuditAction.CREATE,
        entityType: "StudentEnrollmentRequest",
        entityId: created.id,
        afterState: { registration_number: regNo, class_section_id: cls.id },
        request,
        tx,
      });

      // Notify scoped Department/University admins
      const admins = await tx.roleAssignment.findMany({
        where: {
          is_active: true,
          user_id: { not: request.user!.id },
          OR: [
            { role: RoleChoices.DEPARTMENT_ADMIN, department_id: cls.course.department_id },
            { role: RoleChoices.UNIVERSITY_ADMIN, university_id: cls.course.department.university_id },
          ],
        },
        select: { user_id: true },
        take: 10,
      });
      for (const a of admins) {
        await notifyUser({
          recipientId: a.user_id,
          title: "New Student Enrollment Request",
          message: `${created.requested_by_user.full_name} requested enrollment for ${regNo} (${body.full_name}) in ${cls.course.code} ${cls.name}.`,
          category: NotificationCategory.SYSTEM,
          link: "/students",
          tx,
        });
      }

      return created;
    });

    return reply.status(201).send({
      id: reqObj.id,
      university: reqObj.university_id,
      department: reqObj.department_id,
      class_section: reqObj.class_section_id,
      class_section_label: `${reqObj.class_section.course.code} ${reqObj.class_section.name} (${reqObj.class_section.semester.name})`,
      requested_by_name: reqObj.requested_by_user.full_name,
      registration_number: reqObj.registration_number,
      full_name: reqObj.full_name,
      roll_number: reqObj.roll_number,
      status: reqObj.status,
      reason: reqObj.reason,
      created_at: reqObj.created_at.toISOString(),
    });
  });

  app.post(
    "/enrollment-requests/:pk/review/",
    { preHandler: [requireDepartmentAdminOrAbove] },
    async (request) => {
      const { pk } = request.params as { pk: string };
      const univIds = getScopedUniversityIds(request.user!);
      const deptIds = getScopedDepartmentIds(request.user!);

      const existing = await prisma.studentEnrollmentRequest.findFirst({
        where: {
          id: pk,
          ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
          ...(deptIds !== null ? { department_id: { in: Array.from(deptIds) } } : {}),
        },
        include: {
          class_section: { include: { semester: true, course: true } },
        },
      });
      if (!existing) throw new NotFoundError("Enrollment request not found.");
      if (existing.status !== "PENDING") {
        throw new ValidationError("Only PENDING enrollment requests can be reviewed.");
      }

      const body = enrollmentRequestReviewSchema.parse(request.body);
      const updated = await prisma.$transaction(async (tx) => {
        let createdEnrollmentId: string | null = null;
        if (body.decision === "APPROVED") {
          let student = await tx.student.findFirst({
            where: {
              university_id: existing.university_id,
              registration_number: existing.registration_number,
              is_deleted: false,
            },
          });
          if (!student) {
            student = await tx.student.create({
              data: {
                university_id: existing.university_id,
                department_id: existing.department_id,
                registration_number: existing.registration_number,
                full_name: existing.full_name,
                date_of_birth: existing.date_of_birth,
                email: existing.email,
                phone: existing.phone,
                guardian_name: existing.guardian_name,
                metadata: {},
              },
            });
          }
          const dupEnr = await tx.studentEnrollment.findFirst({
            where: {
              student_id: student.id,
              academic_year_id: existing.class_section.semester.academic_year_id,
              semester_id: existing.class_section.semester_id,
              is_deleted: false,
            },
          });
          if (dupEnr) {
            throw new ValidationError(
              `Student ${existing.registration_number} is already enrolled for this semester.`
            );
          }
          const enrollment = await tx.studentEnrollment.create({
            data: {
              student_id: student.id,
              academic_year_id: existing.class_section.semester.academic_year_id,
              semester_id: existing.class_section.semester_id,
              course_id: existing.class_section.course_id,
              class_section_id: existing.class_section_id,
              roll_number: existing.roll_number,
              status: "ACTIVE",
            },
          });
          createdEnrollmentId = enrollment.id;
        }

        const rev = await tx.studentEnrollmentRequest.update({
          where: { id: existing.id },
          data: {
            status: body.decision,
            reviewed_by_id: request.user!.id,
            reviewed_at: new Date(),
            review_remarks: body.review_remarks,
            created_enrollment_id: createdEnrollmentId,
          },
          include: {
            class_section: { include: { course: { select: { code: true } }, semester: { select: { name: true } } } },
            requested_by_user: { select: { full_name: true } },
            reviewed_by: { select: { full_name: true } },
          },
        });

        await recordAuditLog({
          actorId: request.user!.id,
          universityId: existing.university_id,
          action: body.decision === "APPROVED" ? AuditAction.APPROVE : AuditAction.REJECT,
          entityType: "StudentEnrollmentRequest",
          entityId: existing.id,
          afterState: {
            status: body.decision,
            registration_number: existing.registration_number,
            created_enrollment_id: createdEnrollmentId,
          },
          reason: body.review_remarks,
          request,
          tx,
        });

        await notifyUser({
          recipientId: existing.requested_by_user_id,
          title: `Enrollment Request ${body.decision}`,
          message: `Enrollment request for ${existing.registration_number} (${existing.full_name}) was ${body.decision.toLowerCase()}.`,
          category: NotificationCategory.SYSTEM,
          link: "/students",
          tx,
        });

        return rev;
      });

      return {
        id: updated.id,
        status: updated.status,
        review_remarks: updated.review_remarks,
        created_enrollment_id: updated.created_enrollment_id,
        reviewed_by_name: updated.reviewed_by?.full_name ?? null,
        reviewed_at: updated.reviewed_at?.toISOString() ?? null,
      };
    }
  );

  app.get("/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as { department?: string; class_section?: string; search?: string };
    const where = buildStudentWhere(request.user!, q);
    const roles = getUserRoles(request.user!);
    let allowedClassIds: Set<string> | null = null;
    if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
      const assigns = await prisma.staffSubjectAssignment.findMany({
        where: { staff: { user_id: request.user!.id, is_deleted: false, is_active: true }, is_active: true, is_deleted: false },
        select: { class_section_id: true },
      });
      allowedClassIds = new Set(assigns.map((a) => a.class_section_id));
    }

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
      results: rows.map((s) => {
        const serialized = serializeStudent(s);
        if (allowedClassIds !== null) {
          serialized.enrollments = serialized.enrollments.filter((e) =>
            allowedClassIds!.has(e.class_section)
          );
        }
        return serialized;
      }),
      page,
      pageSize,
      request,
    });
  });

  // ---- Dynamic Custom Student Fields ----
  app.get("/custom-fields/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const univIds = getScopedUniversityIds(request.user!);
    const deptIds = getScopedDepartmentIds(request.user!);
    const rows = await prisma.studentFieldDefinition.findMany({
      where: {
        is_active: true,
        ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
        ...(deptIds !== null ? { department_id: { in: Array.from(deptIds) } } : {}),
      },
      orderBy: [{ sort_order: "asc" }, { created_at: "asc" }],
    });
    return rows.map(serializeCustomField);
  });

  app.post("/custom-fields/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const body = customFieldCreateSchema.parse(request.body);
    if (body.field_type === "SELECT" && body.options.length === 0) {
      throw new ValidationError({
        options: "Select fields require at least one dropdown option.",
      });
    }
    const dept = await resolveTargetDepartmentForUser(request.user!, body.department);
    const baseKey =
      body.label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_|_$/g, "")
        .slice(0, 48) || "custom_field";

    let fieldKey = baseKey;
    const existingAll = await prisma.studentFieldDefinition.findMany({
      where: { department_id: dept.id },
      select: { id: true, field_key: true, is_active: true, sort_order: true },
    });
    const activeConflict = existingAll.find((f) => f.field_key === fieldKey && f.is_active);
    if (activeConflict) {
      throw new ValidationError({
        label: `Custom field '${body.label}' already exists.`,
      });
    }
    let suffix = 2;
    while (existingAll.some((f) => f.field_key === fieldKey)) {
      fieldKey = `${baseKey}_${suffix}`;
      suffix += 1;
    }

    const maxOrder = existingAll.reduce((mx, f) => Math.max(mx, f.sort_order), 0);
    const created = await prisma.studentFieldDefinition.create({
      data: {
        university_id: dept.university_id,
        department_id: dept.id,
        field_key: fieldKey,
        label: body.label,
        field_type: body.field_type,
        options: body.field_type === "SELECT" ? body.options : [],
        placeholder: body.placeholder,
        is_required: body.is_required,
        sort_order: maxOrder + 1,
        is_active: true,
        created_by_id: request.user!.id,
      },
    });
    await recordAuditLog({
      actorId: request.user!.id,
      universityId: dept.university_id,
      action: AuditAction.CREATE,
      entityType: "StudentFieldDefinition",
      entityId: created.id,
      afterState: { field_key: created.field_key, field_type: created.field_type },
      request,
    });
    return reply.status(201).send(serializeCustomField(created));
  });

  app.delete("/custom-fields/:pk/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const { pk } = request.params as { pk: string };
    const univIds = getScopedUniversityIds(request.user!);
    const deptIds = getScopedDepartmentIds(request.user!);
    const existing = await prisma.studentFieldDefinition.findFirst({
      where: {
        id: pk,
        is_active: true,
        ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
        ...(deptIds !== null ? { department_id: { in: Array.from(deptIds) } } : {}),
      },
    });
    if (!existing) throw new NotFoundError("Custom student field not found.");
    await prisma.studentFieldDefinition.update({
      where: { id: existing.id },
      data: { is_active: false },
    });
    return reply.status(204).send();
  });

  app.post("/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const body = studentCreateSchema.parse(request.body);
    if (body.date_of_birth && !isValidCalendarDate(body.date_of_birth)) {
      throw new ValidationError({ date_of_birth: "Invalid calendar date of birth." });
    }
    const classSection = await prisma.classSection.findFirst({
      where: { id: body.class_section, is_deleted: false },
      include: { course: true, semester: true },
    });
    if (!classSection) throw new NotFoundError("Class section not found.");

    const department = await resolveTargetDepartmentForUser(
      request.user!,
      body.department || classSection.course.department_id
    );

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

    const normalizedMeta = await validateAndNormalizeCustomMetadata(department.id, body.metadata);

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
          metadata: normalizedMeta as Prisma.InputJsonValue,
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

  app.patch("/:pk/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request) => {
    const { pk } = request.params as { pk: string };
    const where = buildStudentWhere(request.user!, {});
    const existing = await prisma.student.findFirst({ where: { ...where, id: pk } });
    if (!existing) throw new NotFoundError("Student not found.");

    const body = studentUpdateSchema.parse(request.body);
    if (body.date_of_birth && !isValidCalendarDate(body.date_of_birth)) {
      throw new ValidationError({ date_of_birth: "Invalid calendar date of birth." });
    }

    const baseMeta =
      existing.metadata && typeof existing.metadata === "object" && !Array.isArray(existing.metadata)
        ? (existing.metadata as Record<string, unknown>)
        : {};
    const mergedMeta = body.metadata
      ? await validateAndNormalizeCustomMetadata(existing.department_id, {
          ...baseMeta,
          ...body.metadata,
        })
      : undefined;

    const updated = await prisma.student.update({
      where: { id: existing.id },
      data: {
        ...(body.full_name !== undefined ? { full_name: body.full_name.trim() } : {}),
        ...(body.date_of_birth !== undefined ? { date_of_birth: body.date_of_birth } : {}),
        ...(body.email !== undefined ? { email: body.email.trim() } : {}),
        ...(body.phone !== undefined ? { phone: body.phone.trim() } : {}),
        ...(body.guardian_name !== undefined ? { guardian_name: body.guardian_name.trim() } : {}),
        ...(body.is_active !== undefined ? { is_active: body.is_active } : {}),
        ...(mergedMeta !== undefined ? { metadata: mergedMeta as Prisma.InputJsonValue } : {}),
      },
      include: studentInclude,
    });
    return serializeStudent(updated);
  });

  app.get("/:pk/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { pk } = request.params as { pk: string };
    const where = buildStudentWhere(request.user!, {});
    const student = await prisma.student.findFirst({
      where: { ...where, id: pk },
      include: studentInclude,
    });
    if (!student) throw new NotFoundError("Student not found.");
    const serialized = serializeStudent(student);
    const roles = getUserRoles(request.user!);
    if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
      const assigns = await prisma.staffSubjectAssignment.findMany({
        where: { staff: { user_id: request.user!.id, is_deleted: false, is_active: true }, is_active: true, is_deleted: false },
        select: { class_section_id: true },
      });
      const allowed = new Set(assigns.map((a) => a.class_section_id));
      serialized.enrollments = serialized.enrollments.filter((e) => allowed.has(e.class_section));
    }
    return serialized;
  });

  app.delete("/:pk/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const { pk } = request.params as { pk: string };
    const where = buildStudentWhere(request.user!, {});
    const student = await prisma.student.findFirst({ where: { ...where, id: pk } });
    if (!student) throw new NotFoundError("Student not found.");
    const now = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.student.update({
        where: { id: student.id },
        data: { is_deleted: true, deleted_at: now, deleted_by_id: request.user!.id },
      });
      await tx.studentEnrollment.updateMany({
        where: { student_id: student.id, is_deleted: false },
        data: { is_deleted: true, deleted_at: now, deleted_by_id: request.user!.id },
      });
      await recordAuditLog({
        actorId: request.user!.id,
        universityId: student.university_id,
        action: AuditAction.DELETE,
        entityType: "Student",
        entityId: student.id,
        request,
        tx,
      });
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
    const roles = getUserRoles(request.user!);
    if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
      const assigned = await prisma.staffSubjectAssignment.findMany({
        where: { staff: { user_id: request.user!.id }, is_active: true, is_deleted: false },
        select: { class_section_id: true },
      });
      const allowedClasses = new Set(assigned.map((a) => a.class_section_id));
      return student.enrollments
        .filter((e) => allowedClasses.has(e.class_section_id))
        .map(serializeEnrollment);
    }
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
        where: {
          id: { in: uniqueSourceIds },
          is_deleted: false,
          student: {
            is_deleted: false,
            ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
            ...(deptIds !== null ? { department_id: { in: Array.from(deptIds) } } : {}),
          },
        },
        include: { student: true },
      });
      if (sources.length !== uniqueSourceIds.length) {
        throw new ValidationError("One or more source enrollments were not found or outside your scope.");
      }

      const targetSemId = targetClass.semester_id;
      const targetYearId = targetClass.semester.academic_year_id;
      const targetCourseId = targetClass.course_id;
      const newList = [];

      for (const src of sources) {
        if (src.status !== "ACTIVE") {
          throw new ValidationError(
            `Student ${src.student.registration_number} enrollment is ${src.status}; only ACTIVE enrollments can be promoted.`
          );
        }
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
