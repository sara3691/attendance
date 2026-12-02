import { apiClient } from "@/services/api";
import type { PaginatedResponse, StaffProfile } from "@/types/academics";

export async function listStaff(departmentId?: string) {
  const { data } = await apiClient.get<PaginatedResponse<StaffProfile>>("/staff/", {
    params: { page_size: 200, ...(departmentId ? { department: departmentId } : {}) },
  });
  return data.results;
}

export interface StaffColleague {
  id: string;
  full_name: string;
  employee_code: string;
  designation: string;
  department_name: string;
}

export async function listStaffColleagues() {
  const { data } = await apiClient.get<StaffColleague[]>("/staff/colleagues/");
  return data;
}

export async function createStaff(payload: {
  email: string;
  username: string;
  full_name: string;
  password: string;
  department: string;
  employee_code: string;
  designation?: string;
  phone?: string;
  role: "TEACHING_STAFF" | "DEPARTMENT_ADMIN";
}) {
  const { data } = await apiClient.post<StaffProfile>("/staff/", payload);
  return data;
}

export async function resetStaffPassword(
  staffId: string,
  payload: { new_password: string; reason?: string }
) {
  const { data } = await apiClient.post<{ detail: string }>(
    `/staff/${staffId}/reset-password/`,
    payload
  );
  return data;
}
