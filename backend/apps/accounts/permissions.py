from rest_framework.permissions import BasePermission

from apps.accounts.models import RoleChoices


def get_user_roles(user) -> set[str]:
    if not user or not user.is_authenticated:
        return set()
    if user.is_superuser:
        return {RoleChoices.SUPER_ADMIN}
    return set(
        user.role_assignments.filter(is_active=True).values_list("role", flat=True)
    )


def user_has_any_role(user, allowed_roles: set[str]) -> bool:
    return bool(get_user_roles(user) & allowed_roles)


def is_super_admin(user) -> bool:
    return RoleChoices.SUPER_ADMIN in get_user_roles(user)


def get_scoped_university_ids(user) -> set | None:
    """Returns None for unrestricted super-admin access, or a set of allowed university UUIDs."""
    if is_super_admin(user):
        return None
    assignments = user.role_assignments.filter(is_active=True)
    if assignments.filter(role=RoleChoices.UNIVERSITY_ADMIN, university_id__isnull=True).exists():
        return None
    return {a.university_id for a in assignments if a.university_id is not None}


def get_scoped_department_ids(user) -> set | None:
    """Returns None if user has university/super admin scope, or a set of allowed department UUIDs."""
    roles = get_user_roles(user)
    if roles & {RoleChoices.SUPER_ADMIN, RoleChoices.UNIVERSITY_ADMIN}:
        return None
    return {
        a.department_id
        for a in user.role_assignments.filter(is_active=True, department_id__isnull=False)
    }


class HasRolePermission(BasePermission):
    """Base permission class enforcing explicit role allow-lists (deny by default)."""

    allowed_roles: set[str] = set()

    def has_permission(self, request, view) -> bool:
        if not request.user or not request.user.is_authenticated or not request.user.is_active:
            return False
        return user_has_any_role(request.user, self.allowed_roles)


class IsSuperAdmin(HasRolePermission):
    allowed_roles = {RoleChoices.SUPER_ADMIN}


class IsUniversityAdmin(HasRolePermission):
    allowed_roles = {RoleChoices.SUPER_ADMIN, RoleChoices.UNIVERSITY_ADMIN}


class IsDepartmentAdminOrAbove(HasRolePermission):
    allowed_roles = {
        RoleChoices.SUPER_ADMIN,
        RoleChoices.UNIVERSITY_ADMIN,
        RoleChoices.DEPARTMENT_ADMIN,
    }


class IsTeachingStaffOrAbove(HasRolePermission):
    allowed_roles = {
        RoleChoices.SUPER_ADMIN,
        RoleChoices.UNIVERSITY_ADMIN,
        RoleChoices.DEPARTMENT_ADMIN,
        RoleChoices.TEACHING_STAFF,
    }
