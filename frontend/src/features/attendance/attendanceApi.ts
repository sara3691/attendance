import { apiClient } from "@/services/api";
import type { PaginatedResponse } from "@/types/academics";
import type { AttendanceSession, AttendanceStatusType } from "@/types/attendance";

export async function listAttendanceSessionsPaginated(params?: {
  page?: number;
  page_size?: number;
  class_section?: string;
  status?: string;
  academic_date?: string;
}) {
  const { data } = await apiClient.get<PaginatedResponse<AttendanceSession>>(
    "/attendance/sessions/",
    { params: { page_size: 25, ...params } }
  );
  return data;
}

export async function listAttendanceSessions() {
  const data = await listAttendanceSessionsPaginated({ page_size: 100 });
  return data.results;
}

export async function openAttendanceSession(payload: {
  timetable_session: string;
  academic_date?: string;
}) {
  const { data } = await apiClient.post<AttendanceSession>(
    "/attendance/sessions/open/",
    payload
  );
  return data;
}

export async function openExtraAttendanceSession(payload: {
  class_section: string;
  subject: string;
  period_number: number;
  start_time: string;
  end_time: string;
  academic_date?: string;
}) {
  const { data } = await apiClient.post<AttendanceSession>(
    "/attendance/sessions/open-extra/",
    payload
  );
  return data;
}

export async function submitAttendanceSession(
  sessionId: string,
  payload: {
    lock_immediately: boolean;
    records: { student_enrollment: string; status: AttendanceStatusType; remarks?: string }[];
  }
) {
  const { data } = await apiClient.post<AttendanceSession>(
    `/attendance/sessions/${sessionId}/submit/`,
    payload
  );
  return data;
}

export async function correctAttendanceRecords(
  sessionId: string,
  payload: {
    reason: string;
    corrections: { student_enrollment: string; status: AttendanceStatusType; remarks?: string }[];
  }
) {
  const { data } = await apiClient.post<AttendanceSession>(
    `/attendance/sessions/${sessionId}/correct/`,
    payload
  );
  return data;
}

export async function cancelAttendanceSession(sessionId: string, cancellation_reason: string) {
  const { data } = await apiClient.post<AttendanceSession>(
    `/attendance/sessions/${sessionId}/cancel/`,
    { cancellation_reason }
  );
  return data;
}

export interface ScanQrResponse {
  sessionId: string;
  already_marked: boolean;
  scanned_student: {
    student_enrollment: string;
    registration_number: string;
    full_name: string;
    roll_number: string;
    status: AttendanceStatusType;
  };
  present_count: number;
  total_count: number;
  session: AttendanceSession;
}

export async function scanStudentQrAttendance(
  sessionId: string,
  payload: { qr_code: string; status?: "PRESENT" | "OD" }
) {
  const { data } = await apiClient.post<ScanQrResponse>(
    `/attendance/sessions/${sessionId}/scan-qr/`,
    payload
  );
  return data;
}
