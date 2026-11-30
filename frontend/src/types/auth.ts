export type UserRole =
  | "SUPER_ADMIN"
  | "UNIVERSITY_ADMIN"
  | "DEPARTMENT_ADMIN"
  | "TEACHING_STAFF";

export interface RoleAssignment {
  id: string;
  role: UserRole;
  university_id: string | null;
  department_id: string | null;
  is_active: boolean;
}

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  full_name: string;
  is_active: boolean;
  roles: UserRole[];
  role_assignments: RoleAssignment[];
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    request_id?: string;
  };
}
