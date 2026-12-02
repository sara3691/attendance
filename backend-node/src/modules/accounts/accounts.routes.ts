import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { env } from "../../config/env.js";
import {
  AuthenticationError,
  NotFoundError,
  PermissionDeniedError,
  ValidationError,
} from "../../common/errors.js";
import { buildPaginatedResponse, parsePagination } from "../../common/pagination.js";
import { prisma } from "../../db/prisma.js";
import { AuditAction, recordAuditLog } from "../audit/audit.service.js";
import { generateCsrfToken } from "./auth.plugin.js";
import {
  adminResetUserPassword,
  authenticateAndCreateSession,
  changeUserPassword,
  createUserWithRole,
  findUserByIdentifierCaseInsensitive,
  issueJwtPair,
  logoutSession,
  recordFailedLoginAttempt,
  refreshJwtPair,
  serializeUserList,
  serializeUserMe,
  verifyPassword,
} from "./auth.service.js";
import {
  getScopedUniversityIds,
  getUserRoles,
  isSuperAdmin,
  requireAuthenticated,
  requireUniversityAdmin,
  RoleChoices,
} from "./permissions.js";

const loginSchema = z.object({
  identifier: z.string().min(1).max(254),
  password: z.string().min(1),
});

const changePasswordSchema = z.object({
  current_password: z.string().min(1),
  new_password: z.string().min(10),
});

const userCreateSchema = z.object({
  email: z.string().trim().email(),
  username: z.string().trim().min(1).max(64),
  full_name: z.string().trim().min(1).max(150),
  password: z.string().min(10),
  role: z
    .enum([
      RoleChoices.SUPER_ADMIN,
      RoleChoices.UNIVERSITY_ADMIN,
      RoleChoices.DEPARTMENT_ADMIN,
      RoleChoices.TEACHING_STAFF,
    ])
    .default(RoleChoices.TEACHING_STAFF),
  university_id: z.string().uuid().nullable().optional(),
  department_id: z.string().uuid().nullable().optional(),
});

const resetPasswordSchema = z.object({
  new_password: z.string().min(10),
  reason: z.string().max(255).optional().default(""),
});

const tokenObtainSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

const tokenRefreshSchema = z.object({
  refresh: z.string().min(1),
});

export async function accountsRoutes(app: FastifyInstance) {
  app.get("/csrf/", async (_request, reply) => {
    const token = generateCsrfToken();
    reply.setCookie(env.csrfCookieName, token, {
      httpOnly: false,
      sameSite: "lax",
      path: "/",
      secure: env.csrfCookieSecure,
      maxAge: env.sessionCookieAgeSeconds,
    });
    return { detail: "CSRF cookie set." };
  });

  app.post(
    "/login/",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const body = loginSchema.parse(request.body);
      const { user, sessionId } = await authenticateAndCreateSession({
        identifier: body.identifier,
        password: body.password,
        request,
      });

      const rotatedCsrf = generateCsrfToken();
      reply.setCookie(env.sessionCookieName, sessionId, {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: env.sessionCookieSecure,
        maxAge: env.sessionCookieAgeSeconds,
      });
      reply.setCookie(env.csrfCookieName, rotatedCsrf, {
        httpOnly: false,
        sameSite: "lax",
        path: "/",
        secure: env.csrfCookieSecure,
        maxAge: env.sessionCookieAgeSeconds,
      });

      return serializeUserMe(user);
    }
  );

  app.post("/logout/", { preHandler: [requireAuthenticated] }, async (request, reply) => {
    await logoutSession({
      sessionId: request.sessionId,
      user: request.user,
      request,
    });
    reply.clearCookie(env.sessionCookieName, { path: "/" });
    reply.clearCookie(env.csrfCookieName, { path: "/" });
    return { detail: "Logged out successfully." };
  });

  app.get("/me/", { preHandler: [requireAuthenticated] }, async (request) => {
    return serializeUserMe(request.user!);
  });

  app.post(
    "/change-password/",
    {
      preHandler: [requireAuthenticated],
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request) => {
      const body = changePasswordSchema.parse(request.body);
      await changeUserPassword({
        user: request.user!,
        currentPassword: body.current_password,
        newPassword: body.new_password,
        currentSessionId: request.sessionId,
      });
      return { detail: "Password updated successfully." };
    }
  );

  // Native mobile/desktop JWT endpoints (with lockout enforcement)
  app.post(
    "/token/",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (request) => {
      const body = tokenObtainSchema.parse(request.body);
      const user = await findUserByIdentifierCaseInsensitive(body.username);
      if (user?.locked_until && user.locked_until.getTime() > Date.now()) {
        throw new AuthenticationError(
          "Account is temporarily locked due to repeated failed login attempts."
        );
      }
      if (!user || !user.is_active || !(await verifyPassword(user.password, body.password))) {
        if (user && user.is_active) {
          await recordFailedLoginAttempt(user);
        }
        throw new AuthenticationError("No active account found with the given credentials.");
      }
      await prisma.user.update({
        where: { id: user.id },
        data: { failed_login_attempts: 0, locked_until: null, last_login: new Date() },
      });
      await recordAuditLog({
        actorId: user.id,
        action: AuditAction.LOGIN,
        entityType: "User",
        entityId: user.id,
        afterState: { method: "jwt" },
        request,
      });
      return issueJwtPair(user.id);
    }
  );

  app.post("/token/refresh/", async (request) => {
    const body = tokenRefreshSchema.parse(request.body);
    return refreshJwtPair(body.refresh);
  });

  // Admin user management
  app.get("/users/", { preHandler: [requireUniversityAdmin] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const univIds = getScopedUniversityIds(request.user!);
    const where =
      univIds !== null
        ? {
            role_assignments: {
              some: { is_active: true, university_id: { in: Array.from(univIds) } },
            },
          }
        : {};

    const [count, users] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        include: { role_assignments: true },
        orderBy: [{ full_name: "asc" }, { username: "asc" }],
        skip,
        take,
      }),
    ]);

    return buildPaginatedResponse({
      count,
      results: users.map((u) => {
        const serialized = serializeUserList(u);
        if (univIds !== null) {
          serialized.role_assignments = serialized.role_assignments.filter(
            (ra) => ra.is_active && ra.university_id && univIds.has(ra.university_id)
          );
        }
        return serialized;
      }),
      page,
      pageSize,
      request,
    });
  });

  app.post("/users/", { preHandler: [requireUniversityAdmin] }, async (request, reply) => {
    const body = userCreateSchema.parse(request.body);
    if (body.role === RoleChoices.SUPER_ADMIN && !isSuperAdmin(request.user)) {
      throw new PermissionDeniedError("Only a Super Admin can create another Super Admin.");
    }
    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null) {
      if (!body.university_id || !univIds.has(body.university_id)) {
        throw new PermissionDeniedError("Cannot create users outside your assigned university.");
      }
    }
    if (body.university_id) {
      const univ = await prisma.university.findFirst({
        where: { id: body.university_id, is_deleted: false },
      });
      if (!univ) throw new NotFoundError("Selected university not found.");
    }
    if (
      (body.role === RoleChoices.DEPARTMENT_ADMIN || body.role === RoleChoices.TEACHING_STAFF) &&
      !body.department_id
    ) {
      throw new ValidationError({
        department_id: `department_id is required for ${body.role} accounts.`,
      });
    }
    if (body.department_id) {
      const dept = await prisma.department.findFirst({
        where: { id: body.department_id, is_deleted: false },
      });
      if (!dept) throw new NotFoundError("Selected department not found.");
      if (body.university_id && dept.university_id !== body.university_id) {
        throw new ValidationError({
          department_id: "Selected department does not belong to the chosen university.",
        });
      }
    }

    const user = await createUserWithRole(body);
    await recordAuditLog({
      actorId: request.user!.id,
      universityId: body.university_id ?? null,
      action: AuditAction.CREATE,
      entityType: "User",
      entityId: user.id,
      afterState: { username: user.username, role: body.role },
      request,
    });
    return reply.status(201).send(serializeUserList(user));
  });

  app.post(
    "/users/:pk/reset-password/",
    {
      preHandler: [requireUniversityAdmin],
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request) => {
      const { pk } = request.params as { pk: string };
      const targetUser = await prisma.user.findUnique({
        where: { id: pk },
        include: { role_assignments: true },
      });
      if (!targetUser) {
        throw new NotFoundError("User not found.");
      }
      const targetRoles = getUserRoles(targetUser);
      if (targetRoles.has(RoleChoices.SUPER_ADMIN) && !isSuperAdmin(request.user)) {
        throw new PermissionDeniedError(
          "Only a Super Admin can reset another Super Admin's password."
        );
      }
      const univIds = getScopedUniversityIds(request.user!);
      if (univIds !== null) {
        const sharesUniv = targetUser.role_assignments.some(
          (ra) => ra.is_active && ra.university_id && univIds.has(ra.university_id)
        );
        if (!sharesUniv) {
          throw new PermissionDeniedError(
            "Cannot reset password for a user outside your university."
          );
        }
      }
      const body = resetPasswordSchema.parse(request.body);
      await adminResetUserPassword({
        targetUserId: targetUser.id,
        newPassword: body.new_password,
        actor: request.user!,
        reason: body.reason,
        request,
      });
      return { detail: `Password reset successfully for ${targetUser.username}.` };
    }
  );
}
