import { apiClient } from "@/services/api";
import type {
  ExcelImportJob,
  ExcelPreviewResponse,
  PaginatedResponse,
} from "@/types/academics";

export async function uploadStudentExcel(file: File, classSectionId: string) {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("class_section", classSectionId);
  const { data } = await apiClient.post<ExcelImportJob>(
    "/imports/students/upload/",
    formData,
    {
      headers: { "Content-Type": "multipart/form-data" },
    }
  );
  return data;
}

export async function inspectExcelSheet(jobId: string, selectedSheet: string) {
  const { data } = await apiClient.post<ExcelImportJob>(
    `/imports/students/${jobId}/inspect-sheet/`,
    { selected_sheet: selectedSheet }
  );
  return data;
}

export async function previewExcelImport(
  jobId: string,
  payload: {
    selected_sheet: string;
    column_mapping: Record<string, string>;
    duplicate_policy: "FAIL_ON_DUPLICATE" | "SKIP_DUPLICATES";
  }
) {
  const { data } = await apiClient.post<ExcelPreviewResponse>(
    `/imports/students/${jobId}/preview/`,
    payload
  );
  return data;
}

export async function commitExcelImport(jobId: string, skipInvalidRows = false) {
  const { data } = await apiClient.post<ExcelImportJob>(
    `/imports/students/${jobId}/commit/`,
    { skip_invalid_rows: skipInvalidRows }
  );
  return data;
}

export async function downloadErrorReport(jobId: string): Promise<Blob> {
  const { data } = await apiClient.get<Blob>(
    `/imports/students/${jobId}/error-report/`,
    { responseType: "blob" }
  );
  return data;
}

export async function listImportHistory() {
  const { data } = await apiClient.get<PaginatedResponse<ExcelImportJob>>(
    "/imports/students/history/"
  );
  return data.results;
}
