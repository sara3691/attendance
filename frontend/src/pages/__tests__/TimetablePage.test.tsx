import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as academicsApi from "@/features/academics/academicsApi";
import * as authApi from "@/features/auth/authApi";
import { AuthProvider } from "@/features/auth/AuthContext";
import * as staffApi from "@/features/staff/staffApi";
import * as subjectsApi from "@/features/subjects/subjectsApi";
import * as timetableApi from "@/features/timetable/timetableApi";
import { TimetablePage } from "@/pages/TimetablePage";

function renderTimetablePage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AuthProvider>
          <TimetablePage />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe("TimetablePage 6-period weekly grid", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(authApi, "fetchCurrentUser").mockResolvedValue({
      id: "admin-1",
      username: "admin",
      email: "admin@bit.edu",
      full_name: "Admin",
      is_active: true,
      roles: ["SUPER_ADMIN"],
      role_assignments: [],
    });
    vi.spyOn(academicsApi, "listUniversities").mockResolvedValue([
      {
        id: "univ-1",
        name: "BIT",
        code: "BIT",
        timezone: "Asia/Kolkata",
        address: "",
        contact_email: "",
        is_active: true,
      },
    ]);
    vi.spyOn(academicsApi, "listDepartments").mockResolvedValue([
      {
        id: "dept-1",
        university: "univ-1",
        university_name: "BIT",
        name: "CSE",
        code: "CSE",
        is_active: true,
      },
    ]);
    vi.spyOn(academicsApi, "listClassSections").mockResolvedValue([
      {
        id: "cls-1",
        course: "course-1",
        course_name: "B.E. CSE",
        course_code: "BECS",
        department_id: "dept-1",
        semester: "sem-3",
        semester_name: "Semester III",
        academic_year_id: "ay-1",
        name: "A",
        room_code: "CS-201",
        is_active: true,
      },
    ]);
    vi.spyOn(subjectsApi, "listSubjects").mockResolvedValue([
      {
        id: "sub-1",
        department: "dept-1",
        department_name: "CSE",
        course: "course-1",
        course_code: "BECS",
        academic_year: "ay-1",
        semester: "sem-3",
        semester_name: "Semester III",
        code: "CS3301",
        name: "Data Structures",
        subject_type: "THEORY",
        max_internal_marks: "25.00",
        is_active: true,
      },
    ]);
    vi.spyOn(staffApi, "listStaff").mockResolvedValue([
      {
        id: "staff-1",
        user: "u-staff-1",
        username: "karthik",
        email: "karthik@bit.edu",
        full_name: "Prof. Karthik",
        university: "univ-1",
        department: "dept-1",
        department_name: "CSE",
        employee_code: "EMP1",
        designation: "Assistant Professor",
        phone: "",
        is_active: true,
      },
    ]);
    vi.spyOn(subjectsApi, "listStaffAssignments").mockResolvedValue([
      {
        id: "assign-1",
        staff: "staff-1",
        staff_name: "Prof. Karthik",
        staff_employee_code: "EMP1",
        class_section: "cls-1",
        class_section_label: "BECS A",
        subject: "sub-1",
        subject_code: "CS3301",
        subject_name: "Data Structures",
        is_primary: true,
        is_active: true,
      },
    ]);
    vi.spyOn(timetableApi, "listPeriodTemplates").mockResolvedValue([]);
    vi.spyOn(timetableApi, "listSaturdayOverrides").mockResolvedValue([]);
    vi.spyOn(timetableApi, "fetchMyPersonalSchedule").mockResolvedValue({
      sessions: [],
      saturday_overrides: [],
    });
    vi.spyOn(timetableApi, "listTimetableVersions").mockResolvedValue([
      {
        id: "ver-1",
        class_section: "cls-1",
        class_section_label: "BECS A (Semester III)",
        version_number: 1,
        status: "DRAFT",
        is_saturday_custom: false,
        effective_from: null,
        effective_to: null,
        published_at: null,
        notes: "",
        sessions: [],
      },
    ]);
  });

  it("renders 6 period columns Mon-Fri and sets a slot inline inside the grid", async () => {
    const user = userEvent.setup();
    const createSpy = vi.spyOn(timetableApi, "createTimetableSession").mockResolvedValue({
      id: "sess-1",
      timetable_version: "ver-1",
      class_section_id: "cls-1",
      class_section_label: "BECS A",
      day_of_week: 0,
      period_number: 1,
      start_time: "09:00:00",
      end_time: "09:50:00",
      subject: "sub-1",
      subject_code: "CS3301",
      subject_name: "Data Structures",
      staff: "staff-1",
      staff_name: "Prof. Karthik",
      room_code: "CS-201",
      is_break: false,
    });

    renderTimetablePage();

    expect(await screen.findByText(/P6 • Hour 6/i)).toBeInTheDocument();
    expect(screen.getByText("Monday")).toBeInTheDocument();
    expect(screen.getByText("Friday")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /set monday period 1/i }));

    const subjectSelect = screen.getByLabelText(/subject for mon period 1/i);
    await user.selectOptions(subjectSelect, "sub-1");

    // Assigned teacher is auto-selected when subject is chosen
    expect(screen.getByLabelText(/staff for mon period 1/i)).toHaveValue("staff-1");

    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith({
        timetable_version: "ver-1",
        day_of_week: 0,
        period_number: 1,
        start_time: "09:00:00",
        end_time: "09:50:00",
        subject: "sub-1",
        staff: "staff-1",
        room_code: "CS-201",
        is_break: false,
      });
    });
  });
});
