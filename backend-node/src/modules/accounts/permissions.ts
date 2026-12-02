import type { FastifyRequest } from "fastify";
import type { RoleAssignment, User } from "@prisma/client";
import { AuthenticationError, PermissionDeniedError } from "../../common/errors.js";

export const RoleChoices = {
  SUPER_ADMIN: "SUPER_ADMIN",
  UNIVERSITY_ADMIN: "UNIVERSITY_ADMIN",
  DEPARTMENT_ADMIN: "DEPARTMENT_ADMIN",
  TEACHING_STAFF: "TEACHING_STAFF",
} as const;

export type RoleChoice = (typeof RoleChoices)[keyof typeof RoleChoices];

export type AuthenticatedUser = User & {
  role_assignments: RoleAssignment[];
};

export function getUserRoles(user: AuthenticatedUser | null | undefined): Set<string> {
  if (!user) return new Set();
  if (user.is_superuser) return new Set([RoleChoices.SUPER_ADMIN]);
  return new Set(
    user.role_assignments.filter((ra) => ra.is_active).map((ra) => ra.role)
  );
}

export function isSuperAdmin(user: AuthenticatedUser | null | undefined): boolean {
  return getUserRoles(user).has(RoleChoices.SUPER_ADMIN);
}

export function userHasAnyRole(
  user: AuthenticatedUser | null | undefined,
  allowedRoles: readonly string[]
): boolean {
  const roles = getUserRoles(user);
  return allowedRoles.some((r) => roles.has(r));
}

export function getScopedUniversityIds(user: AuthenticatedUser): Set<string> | null {
  if (isSuperAdmin(user)) return null;
  const active = user.role_assignments.filter((a) => a.is_active);
  const univAdminRoles = active.filter((a) => a.role === RoleChoices.UNIVERSITY_ADMIN);
  if (univAdminRoles.length > 0) {
    if (univAdminRoles.some((a) => !a.university_id)) return null;
    return new Set(
      univAdminRoles.map((a) => a.university_id).filter((id): id is string => Boolean(id))
    );
  }
  const deptAdminRoles = active.filter((a) => a.role === RoleChoices.DEPARTMENT_ADMIN);
  const relevant = deptAdminRoles.length > 0 ? deptAdminRoles : active;
  return new Set(
    relevant.map((a) => a.university_id).filter((id): id is string => Boolean(id))
  );
}

export function getScopedDepartmentIds(user: AuthenticatedUser): Set<string> | null {
  const roles = getUserRoles(user);
  if (roles.has(RoleChoices.SUPER_ADMIN) || roles.has(RoleChoices.UNIVERSITY_ADMIN)) {
    return null;
  }
  const active = user.role_assignments.filter((a) => a.is_active);
  const deptAdminRoles = active.filter((a) => a.role === RoleChoices.DEPARTMENT_ADMIN);
  const relevant = deptAdminRoles.length > 0 ? deptAdminRoles : active;
  return new Set(
    relevant.filter((a) => Boolean(a.department_id)).map((a) => a.department_id!)
  );
}

export function requireRoles(allowedRoles: readonly string[]) {
  return async function roleGuard(request: FastifyRequest) {
    if (!request.user) {
      throw new AuthenticationError();
    }
    if (!request.user.is_active) {
      throw new AuthenticationError("User account is inactive.");
    }
    if (!userHasAnyRole(request.user, allowedRoles)) {
      throw new PermissionDeniedError();
    }
  };
}

export const requireSuperAdmin = requireRoles([RoleChoices.SUPER_ADMIN]);
export const requireUniversityAdmin = requireRoles([
  RoleChoices.SUPER_ADMIN,
  RoleChoices.UNIVERSITY_ADMIN,
]);
export const requireDepartmentAdminOrAbove = requireRoles([
  RoleChoices.SUPER_ADMIN,
  RoleChoices.UNIVERSITY_ADMIN,
  RoleChoices.DEPARTMENT_ADMIN,
]);
export const requireTeachingStaffOrAbove = requireRoles([
  RoleChoices.SUPER_ADMIN,
  RoleChoices.UNIVERSITY_ADMIN,
  RoleChoices.DEPARTMENT_ADMIN,
  RoleChoices.TEACHING_STAFF,
]);
export const requireAuthenticated = async (request: FastifyRequest) => {
  if (!request.user) throw new AuthenticationError();
  if (!request.user.is_active) throw new AuthenticationError("User account is inactive.");
};
