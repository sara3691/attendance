import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { createUserWithRole } from "../src/modules/accounts/auth.service.js";
import { RoleChoices } from "../src/modules/accounts/permissions.js";
import { getUniversityNow, getUniversityToday } from "../src/common/timezone.js";
import { authHeaderForUser, createStaffWithUser, resetDatabase } from "./helpers.js";

describe("Phase 4, 5 & 6: Attendance, Substitutions, Holidays, Rules, Best-of-Two & Reports", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ logger: false, rateLimitMax: 5000 });
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await resetDatabase();
  });

  async function seedAcademicFixture() {
    const univ = await prisma.university.create({ data: { name: "GTU", code: "GTU" } });
    const dept = await prisma.department.create({
      data: { university_id: univ.id, name: "CS", code: "CS" },
    });
    const ay = await prisma.academicYear.create({
      data: {
        university_id: univ.id,
        name: "2026-27",
        start_date: "2026-07-01",
        end_date: "2027-05-31",
      },
    });
    const sem = await prisma.semester.create({
      data: {
        academic_year_id: ay.id,
        name: "Sem 1",
        number: 1,
        start_date: "2026-07-01",
        end_date: "2027-05-31",
      },
    });
    const course = await prisma.course.create({
      data: { department_id: dept.id, name: "CS", code: "CS" },
    });
    const cls = await prisma.classSection.create({
      data: { course_id: course.id, semester_id: sem.id, name: "A" },
    });
    const subj = await prisma.subject.create({
      data: {
        department_id: dept.id,
        course_id: course.id,
        academic_year_id: ay.id,
        semester_id: sem.id,
        code: "CS201",
        name: "Systems",
      },
    });
    const univAdmin = await createUserWithRole({
      email: "ua@gtu.edu",
      username: "uadmin",
      full_name: "Univ Admin",
      password: "StrongPassword!123",
      role: RoleChoices.UNIVERSITY_ADMIN,
      university_id: univ.id,
    });
    const deptAdmin = await createUserWithRole({
      email: "da@gtu.edu",
      username: "dadmin",
      full_name: "Dept Admin",
      password: "StrongPassword!123",
      role: RoleChoices.DEPARTMENT_ADMIN,
      university_id: univ.id,
      department_id: dept.id,
    });
    const staff1 = await createStaffWithUser({
      email: "st1@gtu.edu",
      username: "st1",
      full_name: "Staff One",
      password: "StrongPassword!123",
      universityId: univ.id,
      departmentId: dept.id,
      employee_code: "ST1",
    });
    const staff2 = await createStaffWithUser({
      email: "st2@gtu.edu",
      username: "st2",
      full_name: "Staff Two",
      password: "StrongPassword!123",
      universityId: univ.id,
      departmentId: dept.id,
      employee_code: "ST2",
    });
    await prisma.staffSubjectAssignment.create({
      data: { staff_id: staff1.staff.id, class_section_id: cls.id, subject_id: subj.id },
    });

    const st1 = await prisma.student.create({
      data: {
        university_id: univ.id,
        department_id: dept.id,
        registration_number: "R001",
        full_name: "=Alice", // Tests CSV/XLSX formula injection sanitization too!
        metadata: {},
      },
    });
    const enr1 = await prisma.studentEnrollment.create({
      data: {
        student_id: st1.id,
        academic_year_id: ay.id,
        semester_id: sem.id,
        course_id: course.id,
        class_section_id: cls.id,
        roll_number: "1",
      },
    });
    const st2 = await prisma.student.create({
      data: {
        university_id: univ.id,
        department_id: dept.id,
        registration_number: "R002",
        full_name: "Bob",
        metadata: {},
      },
    });
    const enr2 = await prisma.studentEnrollment.create({
      data: {
        student_id: st2.id,
        academic_year_id: ay.id,
        semester_id: sem.id,
        course_id: course.id,
        class_section_id: cls.id,
        roll_number: "2",
      },
    });

    const todayWeekday = getUniversityNow().weekday;
    await prisma.timetableConfiguration.create({
      data: {
        university_id: univ.id,
        regular_weekdays: Array.from(new Set([0, 1, 2, 3, 4, todayWeekday])),
      },
    });
    const ttVer = await prisma.timetableVersion.create({
      data: {
        class_section_id: cls.id,
        version_number: 1,
        status: "PUBLISHED",
        effective_from: "2026-07-01",
      },
    });
    const ttSess1 = await prisma.timetableSession.create({
      data: {
        timetable_version_id: ttVer.id,
        day_of_week: todayWeekday,
        period_number: 1,
        start_time: "09:00:00",
        end_time: "09:50:00",
        subject_id: subj.id,
        staff_id: staff1.staff.id,
      },
    });
    const ttSess2 = await prisma.timetableSession.create({
      data: {
        timetable_version_id: ttVer.id,
        day_of_week: 0,
        period_number: 2,
        start_time: "10:00:00",
        end_time: "10:50:00",
        subject_id: subj.id,
        staff_id: staff1.staff.id,
      },
    });

    return {
      univ,
      dept,
      ay,
      sem,
      course,
      cls,
      subj,
      univAdmin,
      deptAdmin,
      staff1,
      staff2,
      enr1,
      enr2,
      ttSess1,
      ttSess2,
    };
  }

  it("handles attendance open/submit/duplicate-block/correction-audit, substitutes, holidays & leave notifications", async () => {
    const f = await seedAcademicFixture();
    const today = getUniversityToday();

    // Unassigned staff2 blocked from opening attendance
    const blockedOpen = await app.inject({
      method: "POST",
      url: "/api/v1/attendance/sessions/open/",
      payload: { timetable_session: f.ttSess1.id, academic_date: today },
      headers: authHeaderForUser(f.staff2.user.id),
    });
    expect(blockedOpen.statusCode).toBe(403);

    // Request & approve one-time substitute for staff2 on today
    const subReqRes = await app.inject({
      method: "POST",
      url: "/api/v1/substitutions/",
      payload: {
        proposed_substitute: f.staff2.staff.id,
        timetable_session: f.ttSess1.id,
        academic_date: today,
        reason: "Medical checkup",
      },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(subReqRes.statusCode).toBe(201);

    const reviewSub = await app.inject({
      method: "POST",
      url: `/api/v1/substitutions/${subReqRes.json().id}/review/`,
      payload: { decision: "APPROVED", remarks: "OK" },
      headers: authHeaderForUser(f.deptAdmin.id),
    });
    expect(reviewSub.statusCode).toBe(200);
    expect(reviewSub.json().approval.is_used).toBe(false);

    // Substitute staff2 opens and submits attendance (consuming one-time approval)
    const openSub = await app.inject({
      method: "POST",
      url: "/api/v1/attendance/sessions/open/",
      payload: { timetable_session: f.ttSess1.id, academic_date: today },
      headers: authHeaderForUser(f.staff2.user.id),
    });
    expect(openSub.statusCode).toBe(200);
    const attSessionId = openSub.json().id;

    const subSubmit = await app.inject({
      method: "POST",
      url: `/api/v1/attendance/sessions/${attSessionId}/submit/`,
      payload: {
        lock_immediately: true,
        records: [
          { student_enrollment: f.enr1.id, status: "PRESENT" },
          { student_enrollment: f.enr2.id, status: "ABSENT" },
        ],
      },
      headers: authHeaderForUser(f.staff2.user.id),
    });
    expect(subSubmit.statusCode).toBe(200);
    expect(subSubmit.json().status).toBe("LOCKED");

    // Duplicate open/submission rejected
    const dupOpen = await app.inject({
      method: "POST",
      url: "/api/v1/attendance/sessions/open/",
      payload: { timetable_session: f.ttSess1.id, academic_date: today },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(dupOpen.statusCode).toBe(400);

    // Admin correction requires reason and creates correction log
    const corrRes = await app.inject({
      method: "POST",
      url: `/api/v1/attendance/sessions/${attSessionId}/correct/`,
      payload: {
        reason: "OD verified by dean",
        corrections: [{ student_enrollment: f.enr2.id, status: "OD" }],
      },
      headers: authHeaderForUser(f.deptAdmin.id),
    });
    expect(corrRes.statusCode).toBe(200);
    const enr2Rec = corrRes
      .json()
      .records.find((r: { student_enrollment: string }) => r.student_enrollment === f.enr2.id);
    expect(enr2Rec.status).toBe("OD");
    expect(enr2Rec.correction_logs).toHaveLength(1);

    // Declare holiday on a working weekday (2026-08-17 Monday) and confirm new attendance is blocked
    const holDate = "2026-08-17";
    const holRes = await app.inject({
      method: "POST",
      url: "/api/v1/holidays/",
      payload: {
        university: f.univ.id,
        department: f.dept.id,
        date: holDate,
        holiday_type: "FULL_DAY",
        title: "Independence Day",
      },
      headers: authHeaderForUser(f.deptAdmin.id),
    });
    expect(holRes.statusCode).toBe(201);

    const holBlock = await app.inject({
      method: "POST",
      url: "/api/v1/attendance/sessions/open/",
      payload: { timetable_session: f.ttSess2.id, academic_date: holDate },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(holBlock.statusCode).toBe(400);

    // Leave request + review creates notification for staff1
    const leaveRes = await app.inject({
      method: "POST",
      url: "/api/v1/leaves/",
      payload: {
        start_date: "2026-09-01",
        end_date: "2026-09-02",
        leave_type: "CASUAL",
        reason: "Family event",
      },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(leaveRes.statusCode).toBe(201);
    const revLeave = await app.inject({
      method: "POST",
      url: `/api/v1/leaves/${leaveRes.json().id}/review/`,
      payload: { decision: "APPROVED", review_remarks: "Granted" },
      headers: authHeaderForUser(f.deptAdmin.id),
    });
    expect(revLeave.statusCode).toBe(200);

    const notifRes = await app.inject({
      method: "GET",
      url: "/api/v1/notifications/",
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(notifRes.statusCode).toBe(200);
    expect(notifRes.json().results.length).toBeGreaterThanOrEqual(1);
  });

  it("evaluates Best-of-Two normalized percentages, finalizes snapshots, and generates CSV/XLSX/PDF reports", async () => {
    const f = await seedAcademicFixture();

    // Record 1 locked attendance session (enr1 PRESENT, enr2 ABSENT)
    const openRes = await app.inject({
      method: "POST",
      url: "/api/v1/attendance/sessions/open/",
      payload: { timetable_session: f.ttSess1.id, academic_date: getUniversityToday() },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    const sessId = openRes.json().id;
    await app.inject({
      method: "POST",
      url: `/api/v1/attendance/sessions/${sessId}/submit/`,
      payload: {
        lock_immediately: true,
        records: [
          { student_enrollment: f.enr1.id, status: "PRESENT" },
          { student_enrollment: f.enr2.id, status: "ABSENT" },
        ],
      },
      headers: authHeaderForUser(f.staff1.user.id),
    });

    // Create AcademicRule + RuleVersion (Test 1 /50, Test 2 /80, att max 5, assess max 5)
    const ruleRes = await app.inject({
      method: "POST",
      url: "/api/v1/rules/",
      payload: { university: f.univ.id, name: "UG Policy", rule_type: "COMBINED" },
      headers: authHeaderForUser(f.univAdmin.id),
    });
    expect(ruleRes.statusCode).toBe(201);

    const rvRes = await app.inject({
      method: "POST",
      url: `/api/v1/rules/${ruleRes.json().id}/versions/`,
      payload: {
        effective_from: "2026-07-01",
        config: {
          min_required_percentage: "75.00",
          attendance_internal_max: "5.00",
          test1_max_marks: "50.00",
          test2_max_marks: "80.00",
          assessment_internal_max: "5.00",
          rounding_mode: "HALF_UP",
        },
      },
      headers: authHeaderForUser(f.univAdmin.id),
    });
    expect(rvRes.statusCode).toBe(201);
    const rvId = rvRes.json().id;

    // Assign rule version
    const assignRes = await app.inject({
      method: "POST",
      url: "/api/v1/rules/assignments/",
      payload: {
        rule_version: rvId,
        academic_year: f.ay.id,
        semester: f.sem.id,
        class_section: f.cls.id,
      },
      headers: authHeaderForUser(f.univAdmin.id),
    });
    expect(assignRes.statusCode).toBe(201);

    // Create assessment cycle
    const cycRes = await app.inject({
      method: "POST",
      url: "/api/v1/assessments/cycles/",
      payload: {
        class_section: f.cls.id,
        subject: f.subj.id,
        rule_version: rvId,
        name: "CIA 1",
      },
      headers: authHeaderForUser(f.deptAdmin.id),
    });
    expect(cycRes.statusCode).toBe(201);
    const cycleId = cycRes.json().id;
    const t1 = cycRes.json().tests.find((t: { test_number: number }) => t.test_number === 1);
    const t2 = cycRes.json().tests.find((t: { test_number: number }) => t.test_number === 2);

    // Save partial marks -> finalize must fail because MISSING exists
    await app.inject({
      method: "POST",
      url: `/api/v1/assessments/cycles/${cycleId}/save-marks/`,
      payload: {
        entries: [
          { assessment_test: t1.id, student_enrollment: f.enr1.id, status: "SCORED", obtained_marks: "40" }, // 80%
          { assessment_test: t2.id, student_enrollment: f.enr1.id, status: "SCORED", obtained_marks: "72" }, // 90% (wins!)
        ],
      },
      headers: authHeaderForUser(f.staff1.user.id),
    });

    const badFinalize = await app.inject({
      method: "POST",
      url: `/api/v1/assessments/cycles/${cycleId}/finalize/`,
      headers: authHeaderForUser(f.univAdmin.id),
    });
    expect(badFinalize.statusCode).toBe(400);

    // Complete marks for enr2 (Test 1 ABSENT -> 0%, Test 2 SCORED 40/80 -> 50%)
    await app.inject({
      method: "POST",
      url: `/api/v1/assessments/cycles/${cycleId}/save-marks/`,
      payload: {
        entries: [
          { assessment_test: t1.id, student_enrollment: f.enr2.id, status: "ABSENT" },
          { assessment_test: t2.id, student_enrollment: f.enr2.id, status: "SCORED", obtained_marks: "40" },
        ],
      },
      headers: authHeaderForUser(f.staff1.user.id),
    });

    const previewRes = await app.inject({
      method: "GET",
      url: `/api/v1/assessments/cycles/${cycleId}/preview/`,
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(previewRes.statusCode).toBe(200);
    const row1 = previewRes
      .json()
      .rows.find((r: { student_enrollment: string }) => r.student_enrollment === f.enr1.id);
    expect(row1.selected_test_number).toBe(2);
    expect(row1.best_of_two_percentage).toBe("90.00");
    expect(row1.assessment_internal_marks).toBe("4.50");
    expect(row1.attendance_internal_marks).toBe("5.00");
    expect(row1.total_internal_marks).toBe("9.50");

    // Finalize cycle
    const finRes = await app.inject({
      method: "POST",
      url: `/api/v1/assessments/cycles/${cycleId}/finalize/`,
      headers: authHeaderForUser(f.univAdmin.id),
    });
    expect(finRes.statusCode).toBe(200);
    expect(finRes.json()).toHaveLength(2);

    // Dashboard & Reports (JSON + CSV with formula sanitization + XLSX + PDF)
    const dashRes = await app.inject({
      method: "GET",
      url: "/api/v1/reports/dashboard/",
      headers: authHeaderForUser(f.univAdmin.id),
    });
    expect(dashRes.statusCode).toBe(200);
    expect(dashRes.json().total_students).toBe(2);

    // Unscoped SUPER_ADMIN dashboard verifies consolidated $queryRaw table mappings
    const superAdmin = await createUserWithRole({
      email: "sa@gtu.edu",
      username: "sadmin_rep",
      full_name: "Super Admin",
      password: "StrongPassword!123",
      role: RoleChoices.SUPER_ADMIN,
    });
    const superDashRes = await app.inject({
      method: "GET",
      url: "/api/v1/reports/dashboard/",
      headers: authHeaderForUser(superAdmin.id),
    });
    expect(superDashRes.statusCode).toBe(200);
    expect(superDashRes.json().total_students).toBe(2);
    expect(superDashRes.json().pending_leave_requests).toBe(0);

    const csvRes = await app.inject({
      method: "GET",
      url: "/api/v1/reports/export/?type=class_attendance&export_format=csv",
      headers: authHeaderForUser(f.univAdmin.id),
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.body).toContain("'=Alice"); // formula sanitized

    const xlsxRes = await app.inject({
      method: "GET",
      url: "/api/v1/reports/export/?type=best_of_two&export_format=xlsx",
      headers: authHeaderForUser(f.univAdmin.id),
    });
    expect(xlsxRes.statusCode).toBe(200);
    expect(xlsxRes.rawPayload.subarray(0, 2).toString()).toBe("PK");

    const pdfRes = await app.inject({
      method: "GET",
      url: "/api/v1/reports/export/?type=class_attendance&export_format=pdf",
      headers: authHeaderForUser(f.univAdmin.id),
    });
    expect(pdfRes.statusCode).toBe(200);
    expect(pdfRes.rawPayload.subarray(0, 4).toString()).toBe("%PDF");
  });
});
