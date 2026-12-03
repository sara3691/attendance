import { apiClient } from "@/services/api";
import type { PaginatedResponse } from "@/types/academics";
import type {
  PeriodTemplate,
  SaturdayOverride,
  TimetableSession,
  TimetableVersion,
  TodaysEffectiveSessionsResponse,
} from "@/types/timetable";

export async function listPeriodTemplates() {
  const { data } = await apiClient.get<PaginatedResponse<PeriodTemplate>>(
    "/timetable/period-templates/",
    { params: { page_size: 200 } }
  );
  return data.results;
}

export async function createPeriodTemplate(payload: {
  university: string;
  name: string;
  period_number: number;
  start_time: string;
  end_time: string;
  is_break: boolean;
}) {
  const { data } = await apiClient.post<PeriodTemplate>("/timetable/period-templates/", payload);
  return data;
}

export async function listTimetableVersions(classSectionId?: string) {
  const { data } = await apiClient.get<PaginatedResponse<TimetableVersion>>(
    "/timetable/versions/",
    { params: { page_size: 200, ...(classSectionId ? { class_section: classSectionId } : {}) } }
  );
  return data.results;
}

export async function createTimetableVersion(payload: {
  class_section: string;
  is_saturday_custom?: boolean;
  notes?: string;
}) {
  const { data } = await apiClient.post<TimetableVersion>("/timetable/versions/", payload);
  return data;
}

export async function publishTimetableVersion(versionId: string) {
  const { data } = await apiClient.post<TimetableVersion>(
    `/timetable/versions/${versionId}/publish/`
  );
  return data;
}

export async function cloneTimetableVersion(versionId: string) {
  const { data } = await apiClient.post<TimetableVersion>(
    `/timetable/versions/${versionId}/clone-draft/`
  );
  return data;
}

export async function createTimetableSession(payload: {
  timetable_version: string;
  day_of_week: number;
  period_number: number;
  start_time: string;
  end_time: string;
  subject?: string | null;
  staff?: string | null;
  room_code?: string;
  is_break?: boolean;
}) {
  const { data } = await apiClient.post<TimetableSession>("/timetable/sessions/", payload);
  return data;
}

export async function updateTimetableSession(
  sessionId: string,
  payload: {
    day_of_week?: number;
    period_number?: number;
    start_time?: string;
    end_time?: string;
    subject?: string | null;
    staff?: string | null;
    room_code?: string;
    is_break?: boolean;
  }
) {
  const { data } = await apiClient.patch<TimetableSession>(
    `/timetable/sessions/${sessionId}/`,
    payload
  );
  return data;
}

export async function deleteTimetableSession(sessionId: string) {
  await apiClient.delete(`/timetable/sessions/${sessionId}/`);
}

export async function listSaturdayOverrides() {
  const { data } = await apiClient.get<PaginatedResponse<SaturdayOverride>>(
    "/timetable/saturday-overrides/",
    { params: { page_size: 200 } }
  );
  return data.results;
}

export async function createSaturdayOverride(payload: {
  university: string;
  department?: string | null;
  academic_date: string;
  class_section?: string | null;
  mode: "FOLLOW_WEEKDAY" | "CUSTOM_VERSION" | "SPECIAL_WORKING_DAY" | "NO_CLASSES";
  follow_weekday?: number | null;
  custom_timetable_version?: string | null;
  reason?: string;
}) {
  const { data } = await apiClient.post<SaturdayOverride>(
    "/timetable/saturday-overrides/",
    payload
  );
  return data;
}

export async function deleteSaturdayOverride(id: string) {
  await apiClient.delete(`/timetable/saturday-overrides/${id}/`);
}

export async function fetchTodaysEffectiveSessions(params?: {
  date?: string;
  class_section?: string;
}) {
  const { data } = await apiClient.get<TodaysEffectiveSessionsResponse>(
    "/timetable/todays-effective-sessions/",
    { params }
  );
  return data;
}

export interface SubstituteAssignmentItem {
  id: string;
  valid_date: string;
  is_used: boolean;
  timetable_session: TimetableSession;
}

export async function fetchMyPersonalSchedule() {
  const { data } = await apiClient.get<{
    sessions: TimetableSession[];
    saturday_overrides: SaturdayOverride[];
    substitute_assignments?: SubstituteAssignmentItem[];
  }>("/timetable/my-schedule/");
  return data;
}
