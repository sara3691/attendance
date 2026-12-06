import { apiClient } from "@/services/api";
import type {
  CustomFieldType,
  PaginatedResponse,
  Student,
  StudentCustomField,
  StudentEnrollment,
  StudentEnrollmentRequest,
} from "@/types/academics";

export async function listStudents(params?: {
  department?: string;
  class_section?: string;
  search?: string;
  page?: number;
  page_size?: number;
}) {
  const { data } = await apiClient.get<PaginatedResponse<Student>>("/students/", { params });
  return data;
}

export async function createStudent(payload: {
  department?: string;
  registration_number: string;
  full_name: string;
  class_section: string;
  roll_number?: string;
  email?: string;
  phone?: string;
  date_of_birth?: string | null;
  guardian_name?: string;
  metadata?: Record<string, unknown>;
}) {
  const { data } = await apiClient.post<Student>("/students/", payload);
  return data;
}

export async function updateStudent(
  studentId: string,
  payload: Partial<{
    full_name: string;
    email: string;
    phone: string;
    date_of_birth: string | null;
    guardian_name: string;
    metadata: Record<string, unknown>;
    is_active: boolean;
  }>
) {
  const { data } = await apiClient.patch<Student>(`/students/${studentId}/`, payload);
  return data;
}

export async function listStudentCustomFields() {
  const { data } = await apiClient.get<StudentCustomField[]>("/students/custom-fields/");
  return data;
}

export async function createStudentCustomField(payload: {
  department?: string;
  label: string;
  field_type: CustomFieldType;
  options?: string[];
  placeholder?: string;
  is_required?: boolean;
}) {
  const { data } = await apiClient.post<StudentCustomField>("/students/custom-fields/", payload);
  return data;
}

export async function deleteStudentCustomField(fieldId: string) {
  await apiClient.delete(`/students/custom-fields/${fieldId}/`);
}

export async function listEnrollments(params?: {
  class_section?: string;
  status?: string;
}) {
  const { data } = await apiClient.get<PaginatedResponse<StudentEnrollment>>(
    "/students/enrollments/",
    { params: { page_size: 200, ...params } }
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

export async function listEnrollmentRequests(params?: { status?: string; page?: number }) {
  const { data } = await apiClient.get<PaginatedResponse<StudentEnrollmentRequest>>(
    "/students/enrollment-requests/",
    { params: { page_size: 50, ...params } }
  );
  return data;
}

export async function createEnrollmentRequest(payload: {
  class_section: string;
  registration_number: string;
  full_name: string;
  roll_number?: string;
  email?: string;
  phone?: string;
  date_of_birth?: string | null;
  guardian_name?: string;
  reason: string;
}) {
  const { data } = await apiClient.post<StudentEnrollmentRequest>(
    "/students/enrollment-requests/",
    payload
  );
  return data;
}

export async function reviewEnrollmentRequest(
  requestId: string,
  payload: { decision: "APPROVED" | "REJECTED"; review_remarks?: string }
) {
  const { data } = await apiClient.post<StudentEnrollmentRequest>(
    `/students/enrollment-requests/${requestId}/review/`,
    payload
  );
  return data;
}
