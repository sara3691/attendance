import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { NotFoundError, PermissionDeniedError, ValidationError } from "../../common/errors.js";
import { buildPaginatedResponse, parsePagination } from "../../common/pagination.js";
import { prisma } from "../../db/prisma.js";
import {
  adminResetUserPassword,
  hashPassword,
  invalidateAuthCache,
  validatePasswordStrength,
} from "../accounts/auth.service.js";
import {
  getScopedDepartmentIds,
  getScopedUniversityIds,
  getUserRoles,
  requireDepartmentAdminOrAbove,
  requireTeachingStaffOrAbove,
  RoleChoices,
} from "../accounts/permissions.js";
import { AuditAction, recordAuditLog } from "../audit/audit.service.js";

const staffCreateSchema = z.object({
  email: z.string().trim().email(),
  username: z.string().trim().min(1).max(64),
  full_name: z.string().trim().min(1).max(150),
  password: z.string().min(10),
  department: z.string().uuid(),
  employee_code: z.string().trim().min(1).max(64),
  designation: z.string().max(100).optional().default("Assistant Professor"),
  phone: z.string().max(32).optional().default(""),
  role: z
    .enum([RoleChoices.TEACHING_STAFF, RoleChoices.DEPARTMENT_ADMIN])
    .default(RoleChoices.TEACHING_STAFF),
});

const resetPasswordSchema = z.object({
  new_password: z.string().min(10),
  reason: z.string().max(255).optional().default(""),
});

function serializeStaff(sp: {
  id: string;
  user_id: string;
  university_id: string;
  department_id: string;
  employee_code: string;
  designation: string;
  phone: string;
  is_active: boolean;
  created_at: Date;
  user: {
    username: string;
    email: string;
    full_name: string;
    role_assignments?: Array<{ role: string; is_active: boolean }>;
  };
  department: { name: string };
}) {
  const roles = (sp.user.role_assignments || [])
    .filter((r) => r.is_active)
    .map((r) => r.role);
  return {
    id: sp.id,
    user: sp.user_id,
    username: sp.user.username,
    email: sp.user.email,
    full_name: sp.user.full_name,
    university: sp.university_id,
    department: sp.department_id,
    department_name: sp.department.name,
    employee_code: sp.employee_code,
    designation: sp.designation,
    phone: sp.phone,
    is_active: sp.is_active,
    roles,
    created_at: sp.created_at.toISOString(),
  };
}

function buildStaffScopeWhere(user: NonNullable<import("fastify").FastifyRequest["user"]>, deptParam?: string) {
  const roles = getUserRoles(user);
  if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
    return { is_deleted: false, user_id: user.id };
  }
  const univIds = getScopedUniversityIds(user);
  const deptIds = getScopedDepartmentIds(user);
  if (deptParam && deptIds !== null && !deptIds.has(deptParam)) {
    throw new PermissionDeniedError("Cannot view staff from another department.");
  }
  return {
    is_deleted: false,
    ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
    ...(deptIds !== null ? { department_id: { in: Array.from(deptIds) } } : {}),
    ...(deptParam ? { department_id: deptParam } : {}),
  };
}

export async function staffRoutes(app: FastifyInstance) {
  app.get("/colleagues/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const univIds = getScopedUniversityIds(request.user!);
    const rows = await prisma.staffProfile.findMany({
      where: {
        is_deleted: false,
        is_active: true,
        ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
      },
      include: {
        user: { select: { full_name: true } },
        department: { select: { name: true } },
      },
      orderBy: { user: { full_name: "asc" } },
    });
    return rows.map((sp) => ({
      id: sp.id,
      full_name: sp.user.full_name,
      employee_code: sp.employee_code,
      designation: sp.designation,
      department_name: sp.department.name,
    }));
  });

  app.get("/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as { department?: string };
    const where = buildStaffScopeWhere(request.user!, q.department);
    const [count, rows] = await Promise.all([
      prisma.staffProfile.count({ where }),
      prisma.staffProfile.findMany({
        where,
        include: {
          user: {
            select: {
              username: true,
              email: true,
              full_name: true,
              role_assignments: { select: { role: true, is_active: true } },
            },
          },
          department: { select: { name: true } },
        },
        orderBy: { user: { full_name: "asc" } },
        skip,
        take,
      }),
    ]);
    return buildPaginatedResponse({
      count,
      results: rows.map(serializeStaff),
      page,
      pageSize,
      request,
    });
  });

  app.post("/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const body = staffCreateSchema.parse(request.body);
    const department = await prisma.department.findFirst({
      where: { id: body.department, is_deleted: false },
    });
    if (!department) throw new NotFoundError("Department not found.");

    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(department.university_id)) {
      throw new PermissionDeniedError("Cannot create staff in another university.");
    }
    const deptIds = getScopedDepartmentIds(request.user!);
    if (deptIds !== null) {
      if (!deptIds.has(department.id)) {
        throw new PermissionDeniedError("Cannot create staff in another department.");
      }
      if (body.role === RoleChoices.DEPARTMENT_ADMIN) {
        throw new PermissionDeniedError("Department Admin cannot create another Department Admin.");
      }
    }

    validatePasswordStrength(body.password, body);
    const passwordHash = await hashPassword(body.password);
    const existingCi = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM accounts_user
      WHERE LOWER(username) = LOWER(${body.username}) OR LOWER(email) = LOWER(${body.email.toLowerCase()})
      LIMIT 1
    `;
    if (existingCi.length > 0) {
      throw new ValidationError("A user with this username or email already exists.");
    }

    const profile = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email: body.email.toLowerCase(),
          username: body.username,
          full_name: body.full_name,
          password: passwordHash,
          role_assignments: {
            create: {
              role: body.role,
              university_id: department.university_id,
              department_id: department.id,
              is_active: true,
            },
          },
        },
      });
      const sp = await tx.staffProfile.create({
        data: {
          user_id: user.id,
          university_id: department.university_id,
          department_id: department.id,
          employee_code: body.employee_code.toUpperCase(),
          designation: body.designation,
          phone: body.phone,
          is_active: true,
        },
        include: {
          user: {
            select: {
              username: true,
              email: true,
              full_name: true,
              role_assignments: { select: { role: true, is_active: true } },
            },
          },
          department: { select: { name: true } },
        },
      });
      await recordAuditLog({
        actorId: request.user!.id,
        universityId: department.university_id,
        action: AuditAction.CREATE,
        entityType: "StaffProfile",
        entityId: sp.id,
        afterState: {
          employee_code: sp.employee_code,
          department_id: department.id,
          role: body.role,
        },
        request,
        tx,
      });
      return sp;
    });

    return reply.status(201).send(serializeStaff(profile));
  });

  app.post(
    "/:pk/reset-password/",
    {
      preHandler: [requireDepartmentAdminOrAbove],
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request) => {
      const { pk } = request.params as { pk: string };
      const where = buildStaffScopeWhere(request.user!);
      const staffProfile = await prisma.staffProfile.findFirst({
        where: { ...where, id: pk },
        include: {
          user: { include: { role_assignments: true } },
        },
      });
      if (!staffProfile) throw new NotFoundError("Staff profile not found.");

      const univIds = getScopedUniversityIds(request.user!);
      if (univIds !== null && !univIds.has(staffProfile.university_id)) {
        throw new PermissionDeniedError("Cannot reset password for staff in another university.");
      }
      const targetRoles = getUserRoles(staffProfile.user);
      const actorRoles = getUserRoles(request.user!);
      if (targetRoles.has(RoleChoices.SUPER_ADMIN) && !actorRoles.has(RoleChoices.SUPER_ADMIN)) {
        throw new PermissionDeniedError("Only a Super Admin can reset a Super Admin's password.");
      }
      const deptIds = getScopedDepartmentIds(request.user!);
      if (deptIds !== null) {
        if (!deptIds.has(staffProfile.department_id)) {
          throw new PermissionDeniedError("Cannot reset password for staff in another department.");
        }
        if (
          targetRoles.has(RoleChoices.UNIVERSITY_ADMIN) ||
          targetRoles.has(RoleChoices.DEPARTMENT_ADMIN)
        ) {
          throw new PermissionDeniedError(
            "Department Admin can only reset passwords for Teaching Staff."
          );
        }
      }

      const body = resetPasswordSchema.parse(request.body);
      await adminResetUserPassword({
        targetUserId: staffProfile.user.id,
        newPassword: body.new_password,
        actor: request.user!,
        reason: body.reason,
        request,
      });
      return { detail: `Password reset successfully for ${staffProfile.user.username}.` };
    }
  );

  app.delete("/:pk/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const { pk } = request.params as { pk: string };
    const where = buildStaffScopeWhere(request.user!);
    const existing = await prisma.staffProfile.findFirst({
      where: { ...where, id: pk },
      include: { user: { include: { role_assignments: true } } },
    });
    if (!existing) throw new NotFoundError("Staff profile not found.");
    if (existing.user_id === request.user!.id) {
      throw new PermissionDeniedError("Cannot delete your own staff profile.");
    }
    const targetRoles = getUserRoles(existing.user);
    const actorRoles = getUserRoles(request.user!);
    if (targetRoles.has(RoleChoices.SUPER_ADMIN) && !actorRoles.has(RoleChoices.SUPER_ADMIN)) {
      throw new PermissionDeniedError("Only a Super Admin can deactivate a Super Admin staff profile.");
    }
    if (
      getScopedDepartmentIds(request.user!) !== null &&
      (targetRoles.has(RoleChoices.UNIVERSITY_ADMIN) || targetRoles.has(RoleChoices.DEPARTMENT_ADMIN))
    ) {
      throw new PermissionDeniedError("Department Admin can only deactivate Teaching Staff.");
    }

    await prisma.$transaction(async (tx) => {
      await tx.staffProfile.update({
        where: { id: existing.id },
        data: { is_active: false, is_deleted: true, deleted_at: new Date(), deleted_by_id: request.user!.id },
      });
      await tx.staffSubjectAssignment.updateMany({
        where: { staff_id: existing.id, is_active: true },
        data: { is_active: false, is_deleted: true, deleted_at: new Date(), deleted_by_id: request.user!.id },
      });
      await tx.roleAssignment.updateMany({
        where: { user_id: existing.user_id, is_active: true },
        data: { is_active: false },
      });
      await tx.user.update({
        where: { id: existing.user_id },
        data: { is_active: false, password_changed_at: new Date() },
      });
      await tx.userSession.deleteMany({ where: { user_id: existing.user_id } });
      await recordAuditLog({
        actorId: request.user!.id,
        universityId: existing.university_id,
        action: AuditAction.DELETE,
        entityType: "StaffProfile",
        entityId: existing.id,
        request,
        tx,
      });
    });
    invalidateAuthCache({ userId: existing.user_id });
    return reply.status(204).send();
  });
}
