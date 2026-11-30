export interface RuleConfig {
  min_required_percentage: string;
  periods_per_day: number;
  period_duration_minutes: number;
  od_counts_as_present: boolean;
  exempted_treatment: "EXCLUDE_FROM_DENOMINATOR" | "COUNT_AS_PRESENT" | "INCLUDE_IN_DENOMINATOR";
  attendance_internal_max: string;
  test1_name: string;
  test1_max_marks: string;
  test2_name: string;
  test2_max_marks: string;
  assessment_internal_max: string;
  absent_policy: "TREAT_AS_ZERO" | "EXCLUDE_TEST";
  exempted_policy: "USE_OTHER_VALID_TEST" | "EXCLUDE_FROM_ASSESSMENT";
  rounding_mode: "HALF_UP" | "CEILING" | "FLOOR" | "NONE";
  rounding_precision: number;
}

export interface RuleVersion {
  id: string;
  academic_rule: string;
  rule_name: string;
  version_number: number;
  effective_from: string;
  config: RuleConfig;
  created_at: string;
}

export interface AcademicRule {
  id: string;
  university: string;
  name: string;
  rule_type: "ATTENDANCE" | "INTERNAL_ASSESSMENT" | "COMBINED";
  is_active: boolean;
  versions: RuleVersion[];
}

export interface AssessmentTest {
  id: string;
  test_number: 1 | 2;
  name: string;
  max_marks: string;
  conducted_date: string | null;
}

export interface InternalAssessmentCycle {
  id: string;
  academic_year: string;
  semester: string;
  class_section: string;
  class_section_label: string;
  subject: string;
  subject_code: string;
  subject_name: string;
  rule_version: string;
  name: string;
  status: "OPEN" | "FINALIZED";
  tests: AssessmentTest[];
}

export type TestMarkStatusType = "SCORED" | "ABSENT" | "EXEMPTED" | "PENDING" | "MISSING";

export interface StudentTestMark {
  id: string;
  assessment_test: string;
  student_enrollment: string;
  registration_number: string;
  full_name: string;
  obtained_marks: string | null;
  status: TestMarkStatusType;
}

export interface BestOfTwoPreviewRow {
  student_enrollment: string;
  registration_number: string;
  full_name: string;
  test1_status: TestMarkStatusType;
  test1_obtained: string | null;
  test1_max: string;
  test1_percentage: string | null;
  test2_status: TestMarkStatusType;
  test2_obtained: string | null;
  test2_max: string;
  test2_percentage: string | null;
  selected_test_number: 1 | 2 | null;
  best_of_two_percentage: string | null;
  assessment_internal_marks: string;
  attendance_percentage: string | null;
  attendance_internal_marks: string;
  attendance_is_eligible: boolean | null;
  total_internal_marks: string;
}
