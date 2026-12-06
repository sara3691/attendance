import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as academicsApi from "@/features/academics/academicsApi";
import * as authApi from "@/features/auth/authApi";
import { AuthProvider } from "@/features/auth/AuthContext";
import * as studentsApi from "@/features/students/studentsApi";
import { StudentsPage } from "@/pages/StudentsPage";

function renderStudentsPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AuthProvider>
          <StudentsPage />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe("StudentsPage custom fields and QR flow", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(authApi, "fetchCurrentUser").mockResolvedValue({
      id: "admin-1",
      username: "admin",
      email: "admin@periyaruniversity.ac.in",
      full_name: "Admin",
      is_active: true,
      roles: ["SUPER_ADMIN"],
      role_assignments: [],
    });
    vi.spyOn(academicsApi, "listDepartments").mockResolvedValue([
      {
        id: "dept-cs",
        university: "univ-pu",
        university_name: "Periyar University",
        name: "Computer Science",
        code: "CS",
        is_active: true,
      },
    ]);
    vi.spyOn(academicsApi, "listClassSections").mockResolvedValue([
      {
        id: "cls-csa",
        course: "course-1",
        course_name: "B.Sc. Computer Science",
        course_code: "BSCCS",
        department_id: "dept-cs",
        semester: "sem-1",
        semester_name: "Semester III",
        academic_year_id: "ay-1",
        name: "A",
        room_code: "CS-101",
        is_active: true,
      },
    ]);
    vi.spyOn(studentsApi, "listStudents").mockResolvedValue({
      count: 0,
      next: null,
      previous: null,
      results: [],
    });
    vi.spyOn(studentsApi, "listEnrollmentRequests").mockResolvedValue({
      count: 0,
      next: null,
      previous: null,
      results: [],
    });
  });

  it("allows admin to create custom fields and renders them inside manual student entry without department dropdown", async () => {
    const user = userEvent.setup();
    vi.spyOn(studentsApi, "listStudentCustomFields").mockResolvedValue([
      {
        id: "cf-1",
        university: "univ-pu",
        department: "dept-cs",
        field_key: "blood_group",
        label: "Blood Group",
        field_type: "TEXT",
        options: [],
        placeholder: "O+",
        is_required: true,
        sort_order: 1,
        is_active: true,
        created_at: new Date().toISOString(),
      },
    ]);
    const createFieldSpy = vi.spyOn(studentsApi, "createStudentCustomField").mockResolvedValue({
      id: "cf-2",
      university: "univ-pu",
      department: "dept-cs",
      field_key: "bus_route",
      label: "Bus Route",
      field_type: "TEXT",
      options: [],
      placeholder: "",
      is_required: false,
      sort_order: 2,
      is_active: true,
      created_at: new Date().toISOString(),
    });

    renderStudentsPage();

    await user.click(await screen.findByRole("button", { name: /custom fields/i }));
    await user.type(screen.getByLabelText(/field label/i), "Bus Route");
    await user.click(screen.getByRole("button", { name: /create field/i }));

    await waitFor(() => {
      expect(createFieldSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          label: "Bus Route",
          field_type: "TEXT",
        })
      );
    });

    await user.click(screen.getByRole("button", { name: /manual entry/i }));
    expect(await screen.findByPlaceholderText("O+")).toBeInTheDocument();
    expect(screen.queryByText(/select department/i)).not.toBeInTheDocument();
  });
});
