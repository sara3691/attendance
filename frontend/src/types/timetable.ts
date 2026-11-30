export interface Subject {
  id: string;
  department: string;
  department_name: string;
  course: string;
  course_code: string;
  academic_year: string;
  semester: string;
  semester_name: string;
  code: string;
  name: string;
  subject_type: "THEORY" | "PRACTICAL" | "CONFIGURABLE";
  max_internal_marks: string;
  is_active: boolean;
}

export interface StaffSubjectAssignment {
  id: string;
  staff: string;
  staff_name: string;
  staff_employee_code: string;
  class_section: string;
  class_section_label: string;
  subject: string;
  subject_code: string;
  subject_name: string;
  is_primary: boolean;
  is_active: boolean;
}

export interface PeriodTemplate {
  id: string;
  university: string;
  name: string;
  period_number: number;
  start_time: string;
  end_time: string;
  is_break: boolean;
  is_active: boolean;
}

export interface TimetableSession {
  id: string;
  timetable_version: string;
  class_section_id: string;
  class_section_label: string;
  day_of_week: number;
  period_number: number;
  start_time: string;
  end_time: string;
  subject: string | null;
  subject_code?: string;
  subject_name?: string;
  staff: string | null;
  staff_name?: string;
  staff_employee_code?: string;
  room_code: string;
  is_break: boolean;
}

export interface TimetableVersion {
  id: string;
  class_section: string;
  class_section_label: string;
  version_number: number;
  status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  is_saturday_custom: boolean;
  effective_from: string | null;
  effective_to: string | null;
  published_at: string | null;
  notes: string;
  sessions: TimetableSession[];
}

export interface SaturdayOverride {
  id: string;
  university: string;
  academic_date: string;
  class_section: string | null;
  mode: "FOLLOW_WEEKDAY" | "CUSTOM_VERSION" | "SPECIAL_WORKING_DAY" | "NO_CLASSES";
  follow_weekday: number | null;
  custom_timetable_version: string | null;
  reason: string;
}
