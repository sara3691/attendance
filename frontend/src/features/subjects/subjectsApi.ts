import { apiClient } from "@/services/api";
import type { PaginatedResponse } from "@/types/academics";
import type { StaffSubjectAssignment, Subject } from "@/types/timetable";

export async function listSubjects() {
  const { data } = await apiClient.get<PaginatedResponse<Subject>>("/subjects/", {
    params: { page_size: 200 },
  });
  return data.results;
}

export async function createSubject(payload: {
  department: string;
  course: string;
  academic_year: string;
  semester: string;
  code: string;
  name: string;
  subject_type: "THEORY" | "PRACTICAL" | "CONFIGURABLE";
  max_internal_marks: string;
}) {
  const { data } = await apiClient.post<Subject>("/subjects/", payload);
  return data;
}

export async function listStaffAssignments(classSectionId?: string) {
  const { data } = await apiClient.get<PaginatedResponse<StaffSubjectAssignment>>(
    "/staff-assignments/",
    { params: { page_size: 200, ...(classSectionId ? { class_section: classSectionId } : {}) } }
  );
  return data.results;
}

export async function createStaffAssignment(payload: {
  staff: string;
  class_section: string;
  subject: string;
  is_primary?: boolean;
}) {
  const { data } = await apiClient.post<StaffSubjectAssignment>("/staff-assignments/", payload);
  return data;
}
