export interface PaginatedResponse<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

export interface University {
  id: string;
  name: string;
  code: string;
  timezone: string;
  address: string;
  contact_email: string;
  is_active: boolean;
}

export interface Department {
  id: string;
  university: string;
  university_name: string;
  name: string;
  code: string;
  is_active: boolean;
}

export interface Course {
  id: string;
  department: string;
  department_name: string;
  name: string;
  code: string;
  duration_years: number;
  is_active: boolean;
}

export interface AcademicYear {
  id: string;
  university: string;
  name: string;
  start_date: string;
  end_date: string;
  is_current: boolean;
  is_active: boolean;
}

export interface Semester {
  id: string;
  academic_year: string;
  academic_year_name: string;
  name: string;
  number: number;
  start_date: string;
  end_date: string;
  is_current: boolean;
  is_active: boolean;
}

export interface ClassSection {
  id: string;
  course: string;
  course_name: string;
  course_code: string;
  department_id: string;
  semester: string;
  semester_name: string;
  academic_year_id: string;
  name: string;
  room_code: string;
  is_active: boolean;
}

export interface StaffProfile {
  id: string;
  user: string;
  username: string;
  email: string;
  full_name: string;
  university: string;
  department: string;
  department_name: string;
  employee_code: string;
  designation: string;
  phone: string;
  is_active: boolean;
  roles?: string[];
}

export interface StudentEnrollment {
  id: string;
  student: string;
  student_registration_number: string;
  student_full_name: string;
  academic_year: string;
  academic_year_name: string;
  semester: string;
  semester_name: string;
  course: string;
  course_code: string;
  class_section: string;
  class_section_name: string;
  roll_number: string;
  status: "ACTIVE" | "PROMOTED" | "DETAINED" | "DROPPED" | "COMPLETED";
  enrolled_at: string;
}

export type CustomFieldType =
  | "TEXT"
  | "NUMBER"
  | "DATE"
  | "EMAIL"
  | "PHONE"
  | "TEXTAREA"
  | "SELECT"
  | "BOOLEAN";

export interface StudentCustomField {
  id: string;
  university: string;
  department: string;
  field_key: string;
  label: string;
  field_type: CustomFieldType;
  options: string[];
  placeholder: string;
  is_required: boolean;
  sort_order: number;
  is_active: boolean;
  created_at: string;
}

export interface Student {
  id: string;
  university: string;
  department: string;
  department_name: string;
  registration_number: string;
  full_name: string;
  date_of_birth: string | null;
  email: string;
  phone: string;
  guardian_name: string;
  metadata?: Record<string, unknown>;
  qr_token?: string;
  qr_payload?: string;
  is_active: boolean;
  enrollments: StudentEnrollment[];
}

export interface ExcelImportRowPreview {
  row_number: number;
  status: "VALID" | "DUPLICATE" | "ERROR";
  registration_number: string;
  full_name: string;
  roll_number: string;
  email: string;
  phone: string;
  date_of_birth: string | null;
  guardian_name: string;
  errors: string[];
}

export interface ExcelImportJob {
  id: string;
  uploaded_by_name: string;
  department_name: string;
  class_section: string;
  class_section_name: string;
  original_filename: string;
  file_size_bytes: number;
  available_sheets: string[];
  selected_sheet: string;
  detected_headers: string[];
  column_mapping: Record<string, string>;
  duplicate_policy: "FAIL_ON_DUPLICATE" | "SKIP_DUPLICATES";
  status: "UPLOADED" | "PREVIEWED" | "COMPLETED" | "FAILED";
  total_rows: number;
  inserted_rows: number;
  skipped_rows: number;
  duplicate_rows: number;
  failed_rows: number;
  row_errors: ExcelImportRowPreview[];
  created_at: string;
  completed_at: string | null;
}

export interface StudentEnrollmentRequest {
  id: string;
  university: string;
  department: string;
  class_section: string;
  class_section_label: string;
  requested_by_name: string;
  registration_number: string;
  full_name: string;
  roll_number: string;
  email: string;
  phone: string;
  date_of_birth: string | null;
  guardian_name: string;
  reason: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  review_remarks: string;
  created_enrollment_id: string | null;
  created_at: string;
}

export interface ExcelPreviewResponse {
  job_id: string;
  status: string;
  summary: {
    total_rows: number;
    valid_rows: number;
    duplicate_rows: number;
    failed_rows: number;
  };
  preview_rows: ExcelImportRowPreview[];
  row_errors: ExcelImportRowPreview[];
  has_error_report: boolean;
}
