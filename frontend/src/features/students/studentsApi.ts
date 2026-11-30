import { apiClient } from "@/services/api";
import type { PaginatedResponse, Student, StudentEnrollment } from "@/types/academics";

export async function listStudents(params?: {
  department?: string;
  class_section?: string;
  search?: string;
}) {
  const { data } = await apiClient.get<PaginatedResponse<Student>>("/students/", { params });
  return data;
}

export async function createStudent(payload: {
  department: string;
  registration_number: string;
  full_name: string;
  class_section: string;
  roll_number?: string;
  email?: string;
  phone?: string;
  date_of_birth?: string | null;
  guardian_name?: string;
}) {
  const { data } = await apiClient.post<Student>("/students/", payload);
  return data;
}

export async function listEnrollments(params?: {
  class_section?: string;
  status?: string;
}) {
  const { data } = await apiClient.get<PaginatedResponse<StudentEnrollment>>(
    "/students/enrollments/",
    { params }
  );
  return data.results;
}

export async function promoteStudents(payload: {
  source_enrollment_ids: string[];
  target_class_section: string;
}) {
  const { data } = await apiClient.post<{ promoted_count: number }>(
    "/students/promote/",
    payload
  );
  return data;
}
