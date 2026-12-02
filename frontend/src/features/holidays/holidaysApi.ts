import { apiClient } from "@/services/api";
import type { PaginatedResponse } from "@/types/academics";
import type { Holiday, LeaveRequest, SubstituteRequest } from "@/types/attendance";

export async function listLeaves() {
  const { data } = await apiClient.get<PaginatedResponse<LeaveRequest>>("/leaves/", {
    params: { page_size: 200 },
  });
  return data.results;
}

export async function createLeave(payload: {
  start_date: string;
  end_date: string;
  leave_type: "CASUAL" | "MEDICAL" | "ON_DUTY" | "EARNED" | "OTHER";
  reason: string;
}) {
  const { data } = await apiClient.post<LeaveRequest>("/leaves/", payload);
  return data;
}

export async function reviewLeave(
  leaveId: string,
  payload: { decision: "APPROVED" | "REJECTED"; review_remarks?: string }
) {
  const { data } = await apiClient.post<LeaveRequest>(`/leaves/${leaveId}/review/`, payload);
  return data;
}

export async function listHolidays() {
  const { data } = await apiClient.get<PaginatedResponse<Holiday>>("/holidays/", {
    params: { page_size: 200 },
  });
  return data.results;
}

export async function createHoliday(payload: {
  university: string;
  department?: string | null;
  class_section?: string | null;
  date: string;
  holiday_type: "FULL_DAY" | "HALF_DAY_MORNING" | "HALF_DAY_AFTERNOON" | "SPECIAL_WORKING_DAY";
  title: string;
  description?: string;
}) {
  const { data } = await apiClient.post<Holiday>("/holidays/", payload);
  return data;
}

export async function listSubstitutions() {
  const { data } = await apiClient.get<PaginatedResponse<SubstituteRequest>>("/substitutions/", {
    params: { page_size: 200 },
  });
  return data.results;
}

export async function createSubstitution(payload: {
  proposed_substitute: string;
  timetable_session: string;
  academic_date: string;
  reason: string;
}) {
  const { data } = await apiClient.post<SubstituteRequest>("/substitutions/", payload);
  return data;
}

export async function reviewSubstitution(
  id: string,
  payload: { decision: "APPROVED" | "REJECTED"; remarks?: string }
) {
  const { data } = await apiClient.post<SubstituteRequest>(
    `/substitutions/${id}/review/`,
    payload
  );
  return data;
}
