import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as academicsApi from "@/features/academics/academicsApi";
import * as importsApi from "@/features/imports/importsApi";
import { StudentImportPage } from "@/pages/StudentImportPage";

describe("StudentImportPage", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(academicsApi, "listClassSections").mockResolvedValue([
      {
        id: "cls-1",
        course: "c-1",
        course_name: "B.Tech CSE",
        course_code: "BTCSE",
        department_id: "d-1",
        semester: "s-1",
        semester_name: "Sem 1",
        academic_year_id: "ay-1",
        name: "A",
        room_code: "101",
        is_active: true,
      },
    ]);
    vi.spyOn(importsApi, "listImportHistory").mockResolvedValue([]);
  });

  it("uploads workbook, maps custom columns, previews, and commits", async () => {
    const user = userEvent.setup();
    vi.spyOn(importsApi, "uploadStudentExcel").mockResolvedValue({
      id: "job-1",
      uploaded_by_name: "CS Admin",
      department_name: "CSE",
      class_section: "cls-1",
      class_section_name: "A",
      original_filename: "batch.xlsx",
      file_size_bytes: 1024,
      available_sheets: ["Batch2026"],
      selected_sheet: "Batch2026",
      detected_headers: ["Reg No", "Student Name"],
      column_mapping: {},
      duplicate_policy: "FAIL_ON_DUPLICATE",
      status: "UPLOADED",
      total_rows: 0,
      inserted_rows: 0,
      skipped_rows: 0,
      duplicate_rows: 0,
      failed_rows: 0,
      row_errors: [],
      created_at: "2026-11-28T00:00:00Z",
      completed_at: null,
    });

    vi.spyOn(importsApi, "previewExcelImport").mockResolvedValue({
      job_id: "job-1",
      status: "PREVIEWED",
      summary: { total_rows: 1, valid_rows: 1, duplicate_rows: 0, failed_rows: 0 },
      preview_rows: [
        {
          row_number: 2,
          status: "VALID",
          registration_number: "GTU01",
          full_name: "Aarav",
          roll_number: "",
          email: "",
          phone: "",
          date_of_birth: null,
          guardian_name: "",
          errors: [],
        },
      ],
      row_errors: [],
      has_error_report: false,
    });

    vi.spyOn(importsApi, "commitExcelImport").mockResolvedValue({
      id: "job-1",
      uploaded_by_name: "CS Admin",
      department_name: "CSE",
      class_section: "cls-1",
      class_section_name: "A",
      original_filename: "batch.xlsx",
      file_size_bytes: 1024,
      available_sheets: ["Batch2026"],
      selected_sheet: "Batch2026",
      detected_headers: ["Reg No", "Student Name"],
      column_mapping: { registration_number: "Reg No", full_name: "Student Name" },
      duplicate_policy: "FAIL_ON_DUPLICATE",
      status: "COMPLETED",
      total_rows: 1,
      inserted_rows: 1,
      skipped_rows: 0,
      duplicate_rows: 0,
      failed_rows: 0,
      row_errors: [],
      created_at: "2026-11-28T00:00:00Z",
      completed_at: "2026-11-28T00:01:00Z",
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <StudentImportPage />
        </MemoryRouter>
      </QueryClientProvider>
    );

    const classSelect = await screen.findByLabelText(/target class section/i);
    await waitFor(() => expect(screen.getByText(/BTCSE A/i)).toBeInTheDocument());
    await user.selectOptions(classSelect, "cls-1");

    const fileInput = screen.getByLabelText(/excel file/i);
    const dummyFile = new File(["PK\x03\x04test"], "batch.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    await user.upload(fileInput, dummyFile);

    await user.click(screen.getByRole("button", { name: /upload & inspect/i }));
    expect(await screen.findByText(/step 2: worksheet & column mapping/i)).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText(/registration number/i), "Reg No");
    await user.selectOptions(screen.getByLabelText(/student full name/i), "Student Name");

    await user.click(screen.getByRole("button", { name: /validate & preview/i }));
    expect(await screen.findByText(/GTU01/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /confirm & commit import/i }));
    expect(await screen.findByText(/import completed/i)).toBeInTheDocument();
  });
});
