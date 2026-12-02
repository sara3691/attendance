import { apiClient } from "@/services/api";
import type { PaginatedResponse } from "@/types/academics";
import type { AcademicRule, RuleConfig, RuleVersion } from "@/types/assessments";

export async function listAcademicRules() {
  const { data } = await apiClient.get<PaginatedResponse<AcademicRule>>("/rules/", {
    params: { page_size: 200 },
  });
  return data.results;
}

export async function createAcademicRule(payload: {
  university: string;
  name: string;
  rule_type: "ATTENDANCE" | "INTERNAL_ASSESSMENT" | "COMBINED";
}) {
  const { data } = await apiClient.post<AcademicRule>("/rules/", payload);
  return data;
}

export async function patchAcademicRule(
  ruleId: string,
  payload: { name?: string; rule_type?: "ATTENDANCE" | "INTERNAL_ASSESSMENT" | "COMBINED"; is_active?: boolean }
) {
  const { data } = await apiClient.patch<AcademicRule>(`/rules/${ruleId}/`, payload);
  return data;
}

export async function createRuleVersion(
  ruleId: string,
  payload: { effective_from: string; config: Partial<RuleConfig> }
) {
  const { data } = await apiClient.post<RuleVersion>(`/rules/${ruleId}/versions/`, payload);
  return data;
}

export interface RuleAssignment {
  id: string;
  rule_version: string;
  rule_name: string;
  version_number: number;
  academic_year: string;
  semester: string;
  course: string | null;
  class_section: string | null;
  subject: string | null;
  is_active: boolean;
}

export async function listRuleAssignments() {
  const { data } = await apiClient.get<PaginatedResponse<RuleAssignment>>("/rules/assignments/", {
    params: { page_size: 200 },
  });
  return data.results;
}

export async function createRuleAssignment(payload: {
  rule_version: string;
  academic_year: string;
  semester: string;
  course?: string | null;
  class_section?: string | null;
  subject?: string | null;
}) {
  const { data } = await apiClient.post<RuleAssignment>("/rules/assignments/", payload);
  return data;
}

export async function patchRuleAssignment(id: string, payload: { is_active: boolean }) {
  const { data } = await apiClient.patch<RuleAssignment>(`/rules/assignments/${id}/`, payload);
  return data;
}

export async function deleteRuleAssignment(id: string) {
  await apiClient.delete(`/rules/assignments/${id}/`);
}
