import { apiClient } from "@/services/api";
import type { PaginatedResponse } from "@/types/academics";

export interface AdminDashboardData {
  role_view: "ADMIN";
  date: string;
  total_students: number;
  total_staff: number;
  total_departments: number;
  active_classes: number;
  todays_scheduled_sessions: number;
  attendance_summary: Record<string, number>;
  pending_leave_requests: number;
  pending_substitute_requests: number;
  pending_enrollment_requests?: number;
  recent_imports: { id: string; filename: string; status: string; inserted_rows: number; created_at: string }[];
  recent_audit_activity: { id: string; action: string; entity_type: string; actor: string; created_at: string }[];
}

export interface StaffDashboardData {
  role_view: "STAFF";
  date: string;
  assigned_classes_count: number;
  assigned_subjects_count: number;
  todays_timetable: {
    timetable_session_id: string;
    period_number: number;
    start_time: string;
    end_time: string;
    subject_code: string;
    subject_name: string;
    class_section: string;
    attendance_status: string;
  }[];
  attendance_tasks: {
    timetable_session_id: string;
    period_number: number;
    subject_code: string;
    class_section: string;
    attendance_status: string;
  }[];
  my_leaves: { id: string; start_date: string; end_date: string; status: string; reason: string }[];
  my_substitutions: { id: string; academic_date: string; status: string; reason: string }[];
}

export type DashboardSummaryData = AdminDashboardData | StaffDashboardData;

export interface GeneratedReport {
  report_type: string;
  title: string;
  columns: string[];
  rows: Record<string, string | number>[];
}

export interface AuditLogEntry {
  id: string;
  actor_username: string | null;
  actor_name: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  reason: string;
  ip_address: string | null;
  request_id: string;
  created_at: string;
}

export interface NotificationItem {
  id: string;
  title: string;
  message: string;
  category: string;
  is_read: boolean;
  link: string;
  created_at: string;
}

export async function fetchDashboardSummary() {
  const { data } = await apiClient.get<DashboardSummaryData>("/reports/dashboard/");
  return data;
}

export async function generateReport(params: Record<string, string>) {
  const { data } = await apiClient.get<GeneratedReport>("/reports/generate/", { params });
  return data;
}

export async function exportReportFile(params: Record<string, string>, format: "pdf" | "xlsx" | "csv") {
  const { data } = await apiClient.get<Blob>("/reports/export/", {
    params: { ...params, export_format: format },
    responseType: "blob",
  });
  return data;
}

export async function listAuditLogsPaginated(params?: {
  action?: string;
  entity_type?: string;
  page?: number;
  page_size?: number;
}) {
  const { data } = await apiClient.get<PaginatedResponse<AuditLogEntry>>("/audit-logs/", {
    params: { page_size: 25, ...params },
  });
  return data;
}

export async function listAuditLogs(params?: { action?: string; entity_type?: string }) {
  const res = await listAuditLogsPaginated(params);
  return res.results;
}

export async function listNotifications() {
  const { data } = await apiClient.get<PaginatedResponse<NotificationItem>>("/notifications/", {
    params: { page_size: 50 },
  });
  return data.results;
}

export async function markNotificationRead(id: string) {
  const { data } = await apiClient.post<NotificationItem>(`/notifications/${id}/read/`);
  return data;
}
