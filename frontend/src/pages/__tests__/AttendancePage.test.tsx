import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as academicsApi from "@/features/academics/academicsApi";
import * as attendanceApi from "@/features/attendance/attendanceApi";
import * as authApi from "@/features/auth/authApi";
import { AuthProvider } from "@/features/auth/AuthContext";
import * as subjectsApi from "@/features/subjects/subjectsApi";
import * as timetableApi from "@/features/timetable/timetableApi";
import { AttendancePage } from "@/pages/AttendancePage";

function renderAttendancePage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AuthProvider>
          <AttendancePage />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe("AttendancePage Course-Subject-Hour QR attendance", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(authApi, "fetchCurrentUser").mockResolvedValue({
      id: "staff-user-1",
      username: "karthik.cs",
      email: "karthik@periyaruniversity.ac.in",
      full_name: "Prof. Karthik",
      is_active: true,
      roles: ["TEACHING_STAFF"],
      role_assignments: [],
    });
    vi.spyOn(academicsApi, "listClassSections").mockResolvedValue([]);
    vi.spyOn(subjectsApi, "listSubjects").mockResolvedValue([]);
    vi.spyOn(attendanceApi, "listAttendanceSessionsPaginated").mockResolvedValue({
      count: 0,
      next: null,
      previous: null,
      results: [],
    });
    vi.spyOn(timetableApi, "fetchTodaysEffectiveSessions").mockResolvedValue({
      date: "2026-12-07",
      weekday: 0,
      sessions: [
        {
          id: "tt-1",
          timetable_version: "tv-1",
          class_section_id: "cls-1",
          class_section_label: "BSCCS A (Sem III)",
          course_id: "course-bsc",
          course_code: "BSCCS",
          course_name: "B.Sc. Computer Science",
          day_of_week: 0,
          period_number: 1,
          start_time: "09:00:00",
          end_time: "09:50:00",
          subject: "sub-ds",
          subject_code: "CS2301",
          subject_name: "Data Structures",
          staff: "staff-1",
          staff_name: "Prof. Karthik",
          room_code: "CS-101",
          is_break: false,
          attendance_status: "NOT_OPENED",
          attendance_session_id: null,
        },
        {
          id: "tt-2",
          timetable_version: "tv-2",
          class_section_id: "cls-2",
          class_section_label: "MCA A (Sem I)",
          course_id: "course-mca",
          course_code: "MCA",
          course_name: "Master of Computer Applications",
          day_of_week: 0,
          period_number: 3,
          start_time: "10:55:00",
          end_time: "11:45:00",
          subject: "sub-ai",
          subject_code: "MCA101",
          subject_name: "Artificial Intelligence",
          staff: "staff-1",
          staff_name: "Prof. Karthik",
          room_code: "CS-202",
          is_break: false,
          attendance_status: "NOT_OPENED",
          attendance_session_id: null,
        },
      ],
    });
  });

  it("filters scheduled hours by selected course & subject and marks student present via QR scan", async () => {
    const user = userEvent.setup();
    const pendingSession = {
      id: "att-1",
      timetable_session: "tt-2",
      timetable_version: "tv-2",
      class_section: "cls-2",
      class_section_label: "MCA A",
      subject: "sub-ai",
      subject_code: "MCA101",
      subject_name: "Artificial Intelligence",
      scheduled_staff: "staff-1",
      scheduled_staff_name: "Prof. Karthik",
      marked_by_staff: null,
      marked_by_name: null,
      academic_date: "2026-12-07",
      period_number: 3,
      start_time: "10:55:00",
      end_time: "11:45:00",
      status: "PENDING" as const,
      cancellation_reason: "",
      submitted_at: null,
      locked_at: null,
      records: [
        {
          id: "rec-1",
          student_enrollment: "enr-1",
          registration_number: "25PUMCA001",
          full_name: "Ananya K",
          roll_number: "01",
          status: "PENDING" as const,
          remarks: "",
          marked_at: null,
          correction_logs: [],
        },
      ],
    };

    const openSpy = vi.spyOn(attendanceApi, "openAttendanceSession").mockResolvedValue(pendingSession);
    const scanSpy = vi.spyOn(attendanceApi, "scanStudentQrAttendance").mockResolvedValue({
      sessionId: "att-1",
      already_marked: false,
      scanned_student: {
        student_enrollment: "enr-1",
        registration_number: "25PUMCA001",
        full_name: "Ananya K",
        roll_number: "01",
        status: "PRESENT",
      },
      present_count: 1,
      total_count: 1,
      session: {
        ...pendingSession,
        records: [{ ...pendingSession.records[0]!, status: "PRESENT" }],
      },
    });

    renderAttendancePage();

    const courseSelect = await screen.findByLabelText(/choose course/i);
    await waitFor(() => expect(courseSelect).toHaveValue("course-bsc"));

    await user.selectOptions(courseSelect, "course-mca");
    expect(await screen.findByText(/Hour 3/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /open & scan qr/i }));
    await waitFor(() =>
      expect(openSpy).toHaveBeenCalledWith({
        timetable_session: "tt-2",
        academic_date: "2026-12-07",
      })
    );

    const qrInput = await screen.findByLabelText(/scan or paste student qr code/i);
    await user.type(qrInput, "PUCS:STU:token-123");
    await user.click(screen.getByRole("button", { name: /scan qr code/i }));

    await waitFor(() =>
      expect(scanSpy).toHaveBeenCalledWith("att-1", {
        qr_code: "PUCS:STU:token-123",
        status: "PRESENT",
      })
    );
    expect(await screen.findByRole("status")).toHaveTextContent(/Marked Present: 25PUMCA001/i);
  });
});
