export type AttendanceStatusType = "PRESENT" | "ABSENT" | "OD" | "EXEMPTED" | "PENDING";

export interface AttendanceCorrectionLog {
  id: string;
  previous_status: AttendanceStatusType;
  new_status: AttendanceStatusType;
  reason: string;
  corrected_by_name: string;
  corrected_at: string;
}

export interface StudentAttendanceRecord {
  id: string;
  student_enrollment: string;
  registration_number: string;
  full_name: string;
  roll_number: string;
  status: AttendanceStatusType;
  remarks: string;
  marked_at: string | null;
  correction_logs: AttendanceCorrectionLog[];
}

export interface AttendanceSession {
  id: string;
  timetable_session: string | null;
  timetable_version: string;
  is_extra_session?: boolean;
  class_section: string;
  class_section_label: string;
  subject: string;
  subject_code: string;
  subject_name: string;
  scheduled_staff: string;
  scheduled_staff_name: string;
  marked_by_staff: string | null;
  marked_by_name: string | null;
  academic_date: string;
  period_number: number;
  start_time: string;
  end_time: string;
  status: "PENDING" | "SUBMITTED" | "LOCKED" | "CANCELLED";
  cancellation_reason: string;
  submitted_at: string | null;
  locked_at: string | null;
  records: StudentAttendanceRecord[];
}

export interface LeaveRequest {
  id: string;
  staff: string;
  staff_name: string;
  staff_employee_code: string;
  start_date: string;
  end_date: string;
  leave_type: "CASUAL" | "MEDICAL" | "ON_DUTY" | "EARNED" | "OTHER";
  reason: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
  review_remarks: string;
  created_at: string;
}

export interface Holiday {
  id: string;
  university: string;
  department: string | null;
  department_name: string | null;
  class_section: string | null;
  class_section_name: string | null;
  date: string;
  holiday_type: "FULL_DAY" | "HALF_DAY_MORNING" | "HALF_DAY_AFTERNOON" | "SPECIAL_WORKING_DAY";
  title: string;
  description: string;
  auto_cancelled_sessions?: number;
}

export interface SubstituteRequest {
  id: string;
  requesting_staff: string;
  requesting_staff_name: string;
  proposed_substitute: string;
  proposed_substitute_name: string;
  timetable_session: string;
  subject_code: string;
  period_number: number;
  class_section_label: string;
  academic_date: string;
  reason: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED";
}
