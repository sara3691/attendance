import { PrismaClient } from "@prisma/client";
import { env } from "../config/env.js";

function withPostgresTimeouts(url: string): string {
  if (!url.startsWith("postgres")) return url;
  try {
    const parsed = new URL(url);
    if (!parsed.searchParams.has("connect_timeout")) {
      parsed.searchParams.set("connect_timeout", "30");
    }
    if (!parsed.searchParams.has("pool_timeout")) {
      parsed.searchParams.set("pool_timeout", "60");
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

export const prisma = new PrismaClient({
  datasources: {
    db: {
      url: withPostgresTimeouts(env.databaseUrl),
    },
  },
  log: env.nodeEnv === "development" ? ["warn", "error"] : ["error"],
});

/**
 * Ensures partial unique indexes exist across both SQLite and PostgreSQL
 * (matching Django's conditional UniqueConstraint definitions).
 */
export async function ensureDatabaseIndexes(): Promise<void> {
  const isSqlite = env.databaseUrl.startsWith("file:");
  const boolTrue = isSqlite ? "1" : "TRUE";
  const boolFalse = isSqlite ? "0" : "FALSE";

  const statements = [
    `DROP INDEX IF EXISTS "uq_active_role_assignment"`,
    `DROP INDEX IF EXISTS "uq_holiday_scope_date"`,
    `DROP INDEX IF EXISTS "uq_saturday_override_scope"`,
    `DROP INDEX IF EXISTS "uq_active_rule_assignment_scope"`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_active_role_assignment_v2" ON "accounts_role_assignment" ("user_id", "role", COALESCE("university_id", ''), COALESCE("department_id", '')) WHERE "is_active" = ${boolTrue}`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_university_active_code" ON "university_university" ("code") WHERE "is_deleted" = ${boolFalse}`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_department_univ_active_code" ON "departments_department" ("university_id", "code") WHERE "is_deleted" = ${boolFalse}`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_course_dept_active_code" ON "academics_course" ("department_id", "code") WHERE "is_deleted" = ${boolFalse}`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_academic_year_univ_name" ON "academics_academic_year" ("university_id", "name") WHERE "is_deleted" = ${boolFalse}`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_academic_year_single_current" ON "academics_academic_year" ("university_id") WHERE "is_current" = ${boolTrue} AND "is_deleted" = ${boolFalse}`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_semester_year_number" ON "academics_semester" ("academic_year_id", "number") WHERE "is_deleted" = ${boolFalse}`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_class_course_sem_name" ON "academics_class_section" ("course_id", "semester_id", "name") WHERE "is_deleted" = ${boolFalse}`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_staff_univ_employee_code" ON "staff_profile" ("university_id", "employee_code") WHERE "is_deleted" = ${boolFalse}`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_student_univ_reg_number" ON "students_student" ("university_id", "registration_number") WHERE "is_deleted" = ${boolFalse}`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_student_year_semester_enrollment" ON "students_enrollment" ("student_id", "academic_year_id", "semester_id") WHERE "is_deleted" = ${boolFalse}`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_subject_course_sem_code" ON "subjects_subject" ("course_id", "semester_id", "code") WHERE "is_deleted" = ${boolFalse}`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_active_staff_class_subject" ON "subjects_staff_assignment" ("staff_id", "class_section_id", "subject_id") WHERE "is_deleted" = ${boolFalse} AND "is_active" = ${boolTrue}`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_period_template_univ_num" ON "timetable_period_template" ("university_id", "period_number") WHERE "is_deleted" = ${boolFalse}`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_saturday_override_scope_v2" ON "timetable_saturday_override" ("university_id", "academic_date", COALESCE("department_id", ''), COALESCE("class_section_id", ''))`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_holiday_scope_date_v2" ON "holidays_holiday" ("university_id", COALESCE("department_id", ''), COALESCE("class_section_id", ''), "date") WHERE "is_deleted" = ${boolFalse}`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_active_substitute_session_date" ON "substitutions_request" ("timetable_session_id", "academic_date") WHERE "status" IN ('PENDING', 'APPROVED')`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_attendance_class_date_period_active" ON "attendance_session" ("class_section_id", "academic_date", "period_number") WHERE "status" != 'CANCELLED'`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "uq_active_rule_assignment_scope_v2" ON "rules_engine_assignment" ("academic_year_id", "semester_id", COALESCE("course_id", ''), COALESCE("class_section_id", ''), COALESCE("subject_id", '')) WHERE "is_active" = ${boolTrue}`,
  ];

  for (const sql of statements) {
    await prisma.$executeRawUnsafe(sql);
  }
}
