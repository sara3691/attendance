import { apiClient } from "@/services/api";
import type { PaginatedResponse } from "@/types/academics";
import type {
  BestOfTwoPreviewRow,
  FinalizedResultRow,
  InternalAssessmentCycle,
  StudentTestMark,
  TestMarkStatusType,
} from "@/types/assessments";

export async function listAssessmentCycles() {
  const { data } = await apiClient.get<PaginatedResponse<InternalAssessmentCycle>>(
    "/assessments/cycles/",
    { params: { page_size: 200 } }
  );
  return data.results;
}

export async function createAssessmentCycle(payload: {
  class_section: string;
  subject: string;
  rule_version: string;
  name: string;
  test1_name?: string;
  test1_max_marks?: string;
  test2_name?: string;
  test2_max_marks?: string;
  include_model_exam?: boolean;
  model_exam_name?: string;
  model_exam_max_marks?: string;
}) {
  const { data } = await apiClient.post<InternalAssessmentCycle>("/assessments/cycles/", payload);
  return data;
}

export async function listCycleMarks(cycleId: string) {
  const { data } = await apiClient.get<StudentTestMark[]>(
    `/assessments/cycles/${cycleId}/marks/`
  );
  return data;
}

export async function saveCycleMarks(
  cycleId: string,
  entries: {
    assessment_test: string;
    student_enrollment: string;
    status: TestMarkStatusType;
    obtained_marks?: string | null;
  }[]
) {
  const { data } = await apiClient.post(`/assessments/cycles/${cycleId}/save-marks/`, {
    entries,
  });
  return data;
}

export async function correctCycleMark(
  cycleId: string,
  payload: {
    assessment_test: string;
    student_enrollment: string;
    new_status: TestMarkStatusType;
    new_marks?: string | null;
    reason: string;
  }
) {
  const { data } = await apiClient.post<StudentTestMark>(
    `/assessments/cycles/${cycleId}/correct-mark/`,
    payload
  );
  return data;
}

export async function previewBestOfTwo(cycleId: string) {
  const { data } = await apiClient.get<{
    cycle_id: string;
    rule_version_id: string;
    has_model_exam?: boolean;
    blocking_issues: string[];
    rows: BestOfTwoPreviewRow[];
  }>(`/assessments/cycles/${cycleId}/preview/`);
  return data;
}

export async function finalizeAssessmentCycle(cycleId: string) {
  const { data } = await apiClient.post<FinalizedResultRow[]>(
    `/assessments/cycles/${cycleId}/finalize/`
  );
  return data;
}

export async function recalculateAssessmentCycle(
  cycleId: string,
  payload: { rule_version: string; reason: string }
) {
  const { data } = await apiClient.post<FinalizedResultRow[]>(
    `/assessments/cycles/${cycleId}/recalculate/`,
    payload
  );
  return data;
}

export async function listCycleResults(cycleId: string) {
  const { data } = await apiClient.get<FinalizedResultRow[]>(
    `/assessments/cycles/${cycleId}/results/`
  );
  return data;
}
