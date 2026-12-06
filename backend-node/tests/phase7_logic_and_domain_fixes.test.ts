import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { createUserWithRole } from "../src/modules/accounts/auth.service.js";
import { RoleChoices } from "../src/modules/accounts/permissions.js";
import { getUniversityToday } from "../src/common/timezone.js";
import { authHeaderForUser, createStaffWithUser, resetDatabase } from "./helpers.js";

describe("Phase 7 Domain & Security Verification: Model Exam, Saturday Override, Unexpected Holiday, Enrollment Requests, Tenant Isolation", () => {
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

  async function seedDomainFixture() {
    const univ = await prisma.university.create({ data: { name: "Anna Tech", code: "AT" } });
    const dept = await prisma.department.create({
      data: { university_id: univ.id, name: "ECE", code: "ECE" },
    });
    const ay = await prisma.academicYear.create({
      data: {
        university_id: univ.id,
        name: "2026-27",
        start_date: "2026-07-01",
        end_date: "2027-05-31",
        is_current: true,
      },
    });
    const sem = await prisma.semester.create({
      data: {
        academic_year_id: ay.id,
        name: "Sem 3",
        number: 3,
        start_date: "2026-07-01",
        end_date: "2027-05-31",
        is_current: true,
      },
    });
    const course = await prisma.course.create({
      data: { department_id: dept.id, name: "B.E. ECE", code: "BECE" },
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
        code: "EC301",
        name: "Signals",
      },
    });

    const univAdmin = await createUserWithRole({
      email: "ua@at.edu",
      username: "at_uadmin",
      full_name: "AT Univ Admin",
      password: "StrongPassword!123",
      role: RoleChoices.UNIVERSITY_ADMIN,
      university_id: univ.id,
    });
    const deptAdmin = await createUserWithRole({
      email: "da@at.edu",
      username: "at_dadmin",
      full_name: "AT Dept Admin",
      password: "StrongPassword!123",
      role: RoleChoices.DEPARTMENT_ADMIN,
      university_id: univ.id,
      department_id: dept.id,
    });
    const staff1 = await createStaffWithUser({
      email: "st1@at.edu",
      username: "at_st1",
      full_name: "Faculty A",
      password: "StrongPassword!123",
      universityId: univ.id,
      departmentId: dept.id,
      employee_code: "FAC1",
    });
    const staff2 = await createStaffWithUser({
      email: "st2@at.edu",
      username: "at_st2",
      full_name: "Faculty B",
      password: "StrongPassword!123",
      universityId: univ.id,
      departmentId: dept.id,
      employee_code: "FAC2",
    });
    await prisma.staffSubjectAssignment.create({
      data: { staff_id: staff1.staff.id, class_section_id: cls.id, subject_id: subj.id },
    });

    const st1 = await prisma.student.create({
      data: {
        university_id: univ.id,
        department_id: dept.id,
        registration_number: "ECE001",
        full_name: "Karthik",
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

    const tv = await prisma.timetableVersion.create({
      data: {
        class_section_id: cls.id,
        version_number: 1,
        status: "PUBLISHED",
        effective_from: "2026-07-01",
      },
    });
    // Monday Period 1 (day_of_week = 0) & Period 4 Afternoon (14:00)
    const monMorning = await prisma.timetableSession.create({
      data: {
        timetable_version_id: tv.id,
        day_of_week: 0,
        period_number: 1,
        start_time: "09:00:00",
        end_time: "09:50:00",
        subject_id: subj.id,
        staff_id: staff1.staff.id,
      },
    });
    const monAfternoon = await prisma.timetableSession.create({
      data: {
        timetable_version_id: tv.id,
        day_of_week: 0,
        period_number: 4,
        start_time: "14:00:00",
        end_time: "14:50:00",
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
      monMorning,
      monAfternoon,
    };
  }

  it("computes Best-of-One internal tests separately from Model Exam conversion and syncs FinalizedResult on post-finalization correction", async () => {
    const f = await seedDomainFixture();

    // Conducted Monday 2026-08-03 morning session -> Karthik PRESENT (100% -> 5.00/5.00)
    const openRes = await app.inject({
      method: "POST",
      url: "/api/v1/attendance/sessions/open/",
      payload: { timetable_session: f.monMorning.id, academic_date: "2026-08-03" },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(openRes.statusCode).toBe(200);
    const submitRes = await app.inject({
      method: "POST",
      url: `/api/v1/attendance/sessions/${openRes.json().id}/submit/`,
      payload: {
        lock_immediately: true,
        records: [{ student_enrollment: f.enr1.id, status: "PRESENT" }],
      },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(submitRes.statusCode).toBe(200);

    // Create rule with Attendance (5) + Internal Best-of-One (10) + Model Exam (5) = 20 max internal
    const ruleRes = await app.inject({
      method: "POST",
      url: "/api/v1/rules/",
      payload: { university: f.univ.id, name: "AU 20-Mark Split", rule_type: "COMBINED" },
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
          test2_max_marks: "50.00",
          assessment_internal_max: "10.00",
          model_exam_name: "Model Exam",
          model_exam_max_marks: "100.00",
          model_internal_max: "5.00",
          rounding_mode: "HALF_UP",
        },
      },
      headers: authHeaderForUser(f.univAdmin.id),
    });
    expect(rvRes.statusCode).toBe(201);
    const rvId = rvRes.json().id;

    // Create cycle -> auto creates 3 tests (Test 1 INTERNAL, Test 2 INTERNAL, Model MODEL)
    const cycRes = await app.inject({
      method: "POST",
      url: "/api/v1/assessments/cycles/",
      payload: {
        class_section: f.cls.id,
        subject: f.subj.id,
        rule_version: rvId,
        name: "Sem 3 IA + Model",
      },
      headers: authHeaderForUser(f.deptAdmin.id),
    });
    expect(cycRes.statusCode).toBe(201);
    const cycleId = cycRes.json().id;
    const t1 = cycRes.json().tests.find((t: { test_number: number }) => t.test_number === 1);
    const t2 = cycRes.json().tests.find((t: { test_number: number }) => t.test_number === 2);
    const tModel = cycRes.json().tests.find((t: { test_type: string }) => t.test_type === "MODEL");
    expect(tModel).toBeDefined();

    // Save marks: Test 1 = 30/50 (60%), Test 2 = 45/50 (90% -> 9.00/10), Model = 80/100 (80% -> 4.00/5)
    const saveRes = await app.inject({
      method: "POST",
      url: `/api/v1/assessments/cycles/${cycleId}/save-marks/`,
      payload: {
        entries: [
          { assessment_test: t1.id, student_enrollment: f.enr1.id, status: "SCORED", obtained_marks: "30" },
          { assessment_test: t2.id, student_enrollment: f.enr1.id, status: "SCORED", obtained_marks: "45" },
          { assessment_test: tModel.id, student_enrollment: f.enr1.id, status: "SCORED", obtained_marks: "80" },
        ],
      },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(saveRes.statusCode).toBe(200);

    const previewRes = await app.inject({
      method: "GET",
      url: `/api/v1/assessments/cycles/${cycleId}/preview/`,
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(previewRes.statusCode).toBe(200);
    const row = previewRes.json().rows[0];
    expect(row.best_of_two_percentage).toBe("90.00");
    expect(row.assessment_internal_marks).toBe("9.00");
    expect(row.model_exam_percentage).toBe("80.00");
    expect(row.model_internal_marks).toBe("4.00");
    expect(row.attendance_internal_marks).toBe("5.00");
    expect(row.total_internal_marks).toBe("18.00");

    // Finalize & verify FinalizedResult + final_internal_assessment report
    const finRes = await app.inject({
      method: "POST",
      url: `/api/v1/assessments/cycles/${cycleId}/finalize/`,
      headers: authHeaderForUser(f.univAdmin.id),
    });
    expect(finRes.statusCode).toBe(200);
    expect(finRes.json()[0].model_internal_marks).toBe("4.00");
    expect(finRes.json()[0].total_internal_marks).toBe("18.00");

    // Audited mark correction AFTER finalization (Model 80 -> 90 => 4.50, total => 18.50)
    const corrRes = await app.inject({
      method: "POST",
      url: `/api/v1/assessments/cycles/${cycleId}/correct-mark/`,
      payload: {
        assessment_test: tModel.id,
        student_enrollment: f.enr1.id,
        new_status: "SCORED",
        new_marks: "90",
        reason: "Revaluation recount verified",
      },
      headers: authHeaderForUser(f.deptAdmin.id),
    });
    expect(corrRes.statusCode).toBe(200);

    const reportRes = await app.inject({
      method: "GET",
      url: `/api/v1/reports/generate/?type=final_internal_assessment&class_section=${f.cls.id}`,
      headers: authHeaderForUser(f.univAdmin.id),
    });
    expect(reportRes.statusCode).toBe(200);
    expect(reportRes.json().rows[0].model_internal).toBe("4.50");
    expect(reportRes.json().rows[0].total_internal).toBe("18.50");
  });

  it("supports unexpected Saturday FOLLOW_WEEKDAY timetable attendance, extra classes, and auto-cancels/excludes unexpected holidays", async () => {
    const f = await seedDomainFixture();
    // 2026-08-08 is Saturday; 2026-08-10 is Monday
    const saturday = "2026-08-08";
    const monday = "2026-08-10";

    // Without SaturdayOverride, opening Monday session on Saturday is blocked
    const satBlocked = await app.inject({
      method: "POST",
      url: "/api/v1/attendance/sessions/open/",
      payload: { timetable_session: f.monMorning.id, academic_date: saturday },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(satBlocked.statusCode).toBe(400);

    // Declare unexpected Working Saturday following Monday's timetable (FOLLOW_WEEKDAY = 0)
    const ovRes = await app.inject({
      method: "POST",
      url: "/api/v1/timetable/saturday-overrides/",
      payload: {
        university: f.univ.id,
        department: f.dept.id,
        academic_date: saturday,
        mode: "FOLLOW_WEEKDAY",
        follow_weekday: 0,
        reason: "Make-up working Saturday following Monday timetable",
      },
      headers: authHeaderForUser(f.univAdmin.id),
    });
    expect(ovRes.statusCode).toBe(201);

    // Now opening & submitting Monday period 1 on Saturday succeeds!
    const satOpen = await app.inject({
      method: "POST",
      url: "/api/v1/attendance/sessions/open/",
      payload: { timetable_session: f.monMorning.id, academic_date: saturday },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(satOpen.statusCode).toBe(200);
    await app.inject({
      method: "POST",
      url: `/api/v1/attendance/sessions/${satOpen.json().id}/submit/`,
      payload: {
        lock_immediately: true,
        records: [{ student_enrollment: f.enr1.id, status: "PRESENT" }],
      },
      headers: authHeaderForUser(f.staff1.user.id),
    });

    // Also test Extra Class (open-extra) on Monday Period 6
    const extraOpen = await app.inject({
      method: "POST",
      url: "/api/v1/attendance/sessions/open-extra/",
      payload: {
        class_section: f.cls.id,
        subject: f.subj.id,
        period_number: 6,
        start_time: "15:30:00",
        end_time: "16:20:00",
        academic_date: monday,
      },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(extraOpen.statusCode).toBe(200);
    await app.inject({
      method: "POST",
      url: `/api/v1/attendance/sessions/${extraOpen.json().id}/submit/`,
      payload: {
        lock_immediately: true,
        records: [{ student_enrollment: f.enr1.id, status: "ABSENT" }],
      },
      headers: authHeaderForUser(f.staff1.user.id),
    });

    // Also open & submit Monday morning & afternoon sessions before unexpected holiday is declared
    const monMornOpen = await app.inject({
      method: "POST",
      url: "/api/v1/attendance/sessions/open/",
      payload: { timetable_session: f.monMorning.id, academic_date: monday },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(monMornOpen.statusCode).toBe(200);
    await app.inject({
      method: "POST",
      url: `/api/v1/attendance/sessions/${monMornOpen.json().id}/submit/`,
      payload: {
        lock_immediately: true,
        records: [{ student_enrollment: f.enr1.id, status: "ABSENT" }],
      },
      headers: authHeaderForUser(f.staff1.user.id),
    });

    // Declare unexpected HALF_DAY_AFTERNOON holiday on Monday -> extra (15:30) is cancelled, morning (09:00) stays conducted!
    const halfHol = await app.inject({
      method: "POST",
      url: "/api/v1/holidays/",
      payload: {
        university: f.univ.id,
        department: f.dept.id,
        date: monday,
        holiday_type: "HALF_DAY_AFTERNOON",
        title: "Sudden Rain Half-Day Holiday",
      },
      headers: authHeaderForUser(f.deptAdmin.id),
    });
    expect(halfHol.statusCode).toBe(201);
    expect(halfHol.json().auto_cancelled_sessions).toBe(1);

    // Check report -> only Saturday (PRESENT) + Monday morning (ABSENT) count => 1/2 = 50% conducted=2
    const rep = await app.inject({
      method: "GET",
      url: `/api/v1/reports/generate/?type=class_attendance&class_section=${f.cls.id}`,
      headers: authHeaderForUser(f.deptAdmin.id),
    });
    expect(rep.statusCode).toBe(200);
    expect(rep.json().rows[0].conducted).toBe(2);
    expect(rep.json().rows[0].attended).toBe(1);
    expect(rep.json().rows[0].cancelled_excluded).toBe(1);
  });

  it("handles staff student enrollment requests and admin approval creating student and enrollment", async () => {
    const f = await seedDomainFixture();

    // Unassigned staff2 blocked from requesting enrollment into f.cls
    const forbiddenReq = await app.inject({
      method: "POST",
      url: "/api/v1/students/enrollment-requests/",
      payload: {
        class_section: f.cls.id,
        registration_number: "ECE999",
        full_name: "Unauthorized Student",
        reason: "Checking unassigned staff restriction",
      },
      headers: authHeaderForUser(f.staff2.user.id),
    });
    expect(forbiddenReq.statusCode).toBe(403);

    // Assigned staff1 requests new student enrollment
    const reqRes = await app.inject({
      method: "POST",
      url: "/api/v1/students/enrollment-requests/",
      payload: {
        class_section: f.cls.id,
        registration_number: "ECE002",
        full_name: "Priya S",
        roll_number: "2",
        reason: "Late lateral entry admission",
      },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(reqRes.statusCode).toBe(201);
    expect(reqRes.json().status).toBe("PENDING");

    // Dept Admin approves request -> student + enrollment created
    const revRes = await app.inject({
      method: "POST",
      url: `/api/v1/students/enrollment-requests/${reqRes.json().id}/review/`,
      payload: { decision: "APPROVED", review_remarks: "Verified admission memo" },
      headers: authHeaderForUser(f.deptAdmin.id),
    });
    expect(revRes.statusCode).toBe(200);
    expect(revRes.json().status).toBe("APPROVED");

    const studentsList = await app.inject({
      method: "GET",
      url: `/api/v1/students/?class_section=${f.cls.id}`,
      headers: authHeaderForUser(f.deptAdmin.id),
    });
    expect(studentsList.json().count).toBe(2);
    expect(
      studentsList.json().results.some((s: { registration_number: string }) => s.registration_number === "ECE002")
    ).toBe(true);
  });

  it("enforces JWT revocation on password reset, blocks staff on approved leave, and preserves tenant scope in daily reports", async () => {
    const f = await seedDomainFixture();
    const otherUniv = await prisma.university.create({ data: { name: "Other Univ", code: "OU" } });
    const otherDept = await prisma.department.create({
      data: { university_id: otherUniv.id, name: "IT", code: "IT" },
    });
    const otherAy = await prisma.academicYear.create({
      data: {
        university_id: otherUniv.id,
        name: "2026-27",
        start_date: "2026-07-01",
        end_date: "2027-05-31",
      },
    });
    const otherSem = await prisma.semester.create({
      data: {
        academic_year_id: otherAy.id,
        name: "Sem 1",
        number: 1,
        start_date: "2026-07-01",
        end_date: "2027-05-31",
      },
    });
    const otherCourse = await prisma.course.create({
      data: { department_id: otherDept.id, name: "B.Tech IT", code: "IT" },
    });
    const otherCls = await prisma.classSection.create({
      data: { course_id: otherCourse.id, semester_id: otherSem.id, name: "A" },
    });
    const otherSubj = await prisma.subject.create({
      data: {
        department_id: otherDept.id,
        course_id: otherCourse.id,
        academic_year_id: otherAy.id,
        semester_id: otherSem.id,
        code: "IT101",
        name: "Web",
      },
    });
    const otherStaff = await createStaffWithUser({
      email: "ost@ou.edu",
      username: "ost",
      full_name: "Other Staff",
      password: "StrongPassword!123",
      universityId: otherUniv.id,
      departmentId: otherDept.id,
      employee_code: "O1",
    });
    const otherTv = await prisma.timetableVersion.create({
      data: { class_section_id: otherCls.id, version_number: 1, status: "PUBLISHED" },
    });
    await prisma.attendanceSession.create({
      data: {
        timetable_version_id: otherTv.id,
        class_section_id: otherCls.id,
        subject_id: otherSubj.id,
        scheduled_staff_id: otherStaff.staff.id,
        academic_date: "2026-08-03",
        period_number: 1,
        start_time: "09:00:00",
        end_time: "09:50:00",
        status: "LOCKED",
      },
    });

    // Tenant A admin querying daily_attendance with ?semester=f.sem.id must never leak OU's data (0 rows)
    const dailyRep = await app.inject({
      method: "GET",
      url: `/api/v1/reports/generate/?type=daily_attendance&semester=${f.sem.id}`,
      headers: authHeaderForUser(f.univAdmin.id),
    });
    expect(dailyRep.statusCode).toBe(200);
    expect(dailyRep.json().rows).toHaveLength(0);

    // Obtain JWT for staff1, then reset password via univAdmin -> previously issued JWT must be rejected (401)
    const tokenRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/token/",
      payload: { username: f.staff1.user.username, password: "StrongPassword!123" },
    });
    expect(tokenRes.statusCode).toBe(200);
    const oldToken = tokenRes.json().access as string;
    const beforeReset = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me/",
      headers: { authorization: `Bearer ${oldToken}` },
    });
    expect(beforeReset.statusCode).toBe(200);

    await new Promise((r) => setTimeout(r, 25));
    const resetRes = await app.inject({
      method: "POST",
      url: `/api/v1/auth/users/${f.staff1.user.id}/reset-password/`,
      payload: { new_password: "NewStrongPassword!456" },
      headers: authHeaderForUser(f.univAdmin.id),
    });
    expect(resetRes.statusCode).toBe(200);

    const afterReset = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me/",
      headers: { authorization: `Bearer ${oldToken}` },
    });
    expect(afterReset.statusCode).toBe(401);

    // Approved leave blocks staff1 from opening attendance on leave date
    const leaveDate = "2026-08-17"; // Monday
    const leaveRes = await app.inject({
      method: "POST",
      url: "/api/v1/leaves/",
      payload: {
        start_date: leaveDate,
        end_date: leaveDate,
        leave_type: "CASUAL",
        reason: "Personal leave",
      },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(leaveRes.statusCode).toBe(201);
    await app.inject({
      method: "POST",
      url: `/api/v1/leaves/${leaveRes.json().id}/review/`,
      payload: { decision: "APPROVED" },
      headers: authHeaderForUser(f.deptAdmin.id),
    });

    const blockedOnLeave = await app.inject({
      method: "POST",
      url: "/api/v1/attendance/sessions/open/",
      payload: { timetable_session: f.monMorning.id, academic_date: leaveDate },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(blockedOnLeave.statusCode).toBe(403);
    expect(getUniversityToday().length).toBe(10);
  });

  it("supports custom dynamic student fields, student QR tokens, Course/Subject/Hour QR attendance scanning, and timetable change immutability", async () => {
    const f = await seedDomainFixture();

    // 1. Admin defines dynamic custom student fields (Blood Group + Hosteller)
    const fBlood = await app.inject({
      method: "POST",
      url: "/api/v1/students/custom-fields/",
      payload: {
        label: "Blood Group",
        field_type: "SELECT",
        options: ["O+", "A+", "B+"],
        is_required: true,
      },
      headers: authHeaderForUser(f.deptAdmin.id),
    });
    expect(fBlood.statusCode).toBe(201);
    expect(fBlood.json().field_key).toBe("blood_group");

    // Required custom field validation when enrolling a student (without passing explicit department)
    const missingMetaRes = await app.inject({
      method: "POST",
      url: "/api/v1/students/",
      payload: {
        class_section: f.cls.id,
        registration_number: "PU26CS02",
        full_name: "Divya S",
        roll_number: "02",
      },
      headers: authHeaderForUser(f.deptAdmin.id),
    });
    expect(missingMetaRes.statusCode).toBe(400);

    const okStuRes = await app.inject({
      method: "POST",
      url: "/api/v1/students/",
      payload: {
        class_section: f.cls.id,
        registration_number: "PU26CS02",
        full_name: "Divya S",
        roll_number: "02",
        metadata: { blood_group: "O+" },
      },
      headers: authHeaderForUser(f.deptAdmin.id),
    });
    expect(okStuRes.statusCode).toBe(201);
    expect(okStuRes.json().metadata.blood_group).toBe("O+");
    expect(okStuRes.json().qr_token).toBeTruthy();
    expect(okStuRes.json().qr_payload).toBe(`PUCS:STU:${okStuRes.json().qr_token}`);

    // 2. Assign staff2 a different subject & different period (even if staff1 also assigned in same class),
    // verify staff1 only sees staff1's scheduled hours on 2026-08-03 and cannot mark staff2's hour
    const subj2 = await prisma.subject.create({
      data: {
        department_id: f.dept.id,
        course_id: f.course.id,
        academic_year_id: f.ay.id,
        semester_id: f.sem.id,
        code: "CS302",
        name: "DBMS",
      },
    });
    await prisma.staffSubjectAssignment.create({
      data: { staff_id: f.staff2.staff.id, class_section_id: f.cls.id, subject_id: subj2.id },
    });
    // Set Mon & today weekday active in TimetableConfiguration so v2 applies on today's date
    const today = getUniversityToday();
    const todayWday = (await import("../src/common/timezone.js")).getCalendarWeekday(today);
    await prisma.timetableConfiguration.upsert({
      where: { university_id: f.univ.id },
      update: { regular_weekdays: Array.from(new Set([0, 1, 2, 3, 4, todayWday])) },
      create: {
        university_id: f.univ.id,
        regular_weekdays: Array.from(new Set([0, 1, 2, 3, 4, todayWday])),
      },
    });

    // Clone v1 -> v2 and add P2 for staff2 on both Mon and today's weekday
    const draftV2 = await app.inject({
      method: "POST",
      url: `/api/v1/timetable/versions/${f.monMorning.timetable_version_id}/clone-draft/`,
      headers: authHeaderForUser(f.deptAdmin.id),
    });
    expect(draftV2.statusCode).toBe(201);
    await app.inject({
      method: "POST",
      url: "/api/v1/timetable/sessions/",
      payload: {
        timetable_version: draftV2.json().id,
        day_of_week: 0,
        period_number: 2,
        start_time: "10:00:00",
        end_time: "10:50:00",
        subject: subj2.id,
        staff: f.staff2.staff.id,
      },
      headers: authHeaderForUser(f.deptAdmin.id),
    });
    if (todayWday !== 0) {
      await app.inject({
        method: "POST",
        url: "/api/v1/timetable/sessions/",
        payload: {
          timetable_version: draftV2.json().id,
          day_of_week: todayWday,
          period_number: 1,
          start_time: "09:00:00",
          end_time: "09:50:00",
          subject: f.subj.id,
          staff: f.staff1.staff.id,
        },
        headers: authHeaderForUser(f.deptAdmin.id),
      });
      await app.inject({
        method: "POST",
        url: "/api/v1/timetable/sessions/",
        payload: {
          timetable_version: draftV2.json().id,
          day_of_week: todayWday,
          period_number: 2,
          start_time: "10:00:00",
          end_time: "10:50:00",
          subject: subj2.id,
          staff: f.staff2.staff.id,
        },
        headers: authHeaderForUser(f.deptAdmin.id),
      });
    }

    // First mark attendance under v1 on Mon 2026-08-03 P1 (f.subj, staff1) using QR scan
    const openV1Res = await app.inject({
      method: "POST",
      url: "/api/v1/attendance/sessions/open/",
      payload: { timetable_session: f.monMorning.id, academic_date: "2026-08-03" },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(openV1Res.statusCode).toBe(200);
    const v1SessId = openV1Res.json().id;

    // QR Scan Divya S into v1SessId
    const scanRes = await app.inject({
      method: "POST",
      url: `/api/v1/attendance/sessions/${v1SessId}/scan-qr/`,
      payload: { qr_code: okStuRes.json().qr_payload },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(scanRes.statusCode).toBe(200);
    expect(scanRes.json().scanned_student.registration_number).toBe("PU26CS02");
    expect(scanRes.json().scanned_student.status).toBe("PRESENT");

    // Invalid QR rejected
    const badScanRes = await app.inject({
      method: "POST",
      url: `/api/v1/attendance/sessions/${v1SessId}/scan-qr/`,
      payload: { qr_code: "PUCS:STU:00000000-0000-0000-0000-000000000000" },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(badScanRes.statusCode).toBe(400);

    // Submit v1 session (marking enr1 ABSENT, PU26CS02 PRESENT)
    const divyaEnrId = okStuRes.json().enrollments[0].id as string;
    const submitV1 = await app.inject({
      method: "POST",
      url: `/api/v1/attendance/sessions/${v1SessId}/submit/`,
      payload: {
        lock_immediately: true,
        records: [
          { student_enrollment: f.enr1.id, status: "ABSENT" },
          { student_enrollment: divyaEnrId, status: "PRESENT" },
        ],
      },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(submitV1.statusCode).toBe(200);

    // Now publish v2 (changing timetable!) — old locked v1 attendance data stays immutable!
    const pubV2 = await app.inject({
      method: "POST",
      url: `/api/v1/timetable/versions/${draftV2.json().id}/publish/`,
      headers: authHeaderForUser(f.deptAdmin.id),
    });
    expect(pubV2.statusCode).toBe(200);

    const oldAttCheck = await app.inject({
      method: "GET",
      url: `/api/v1/attendance/sessions/${v1SessId}/`,
      headers: authHeaderForUser(f.deptAdmin.id),
    });
    expect(oldAttCheck.statusCode).toBe(200);
    expect(oldAttCheck.json().subject_code).toBe(f.subj.code);
    expect(oldAttCheck.json().status).toBe("LOCKED");

    // On today (effective_from = today), staff1 fetches todays-effective-sessions -> ONLY sees staff1's hours, NOT staff2's P2
    const effRes = await app.inject({
      method: "GET",
      url: `/api/v1/timetable/todays-effective-sessions/?date=${today}`,
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(effRes.statusCode).toBe(200);
    expect(effRes.json().sessions.length).toBeGreaterThan(0);
    expect(effRes.json().sessions.every((s: { staff: string }) => s.staff === f.staff1.staff.id)).toBe(true);
    expect(effRes.json().sessions[0].course_code).toBe(f.course.code);
    expect(effRes.json().sessions.some((s: { period_number: number }) => s.period_number === 2)).toBe(false);

    // staff1 cannot open staff2's P2 slot on v2 (today)
    const v2P2 = pubV2.json().sessions.find(
      (s: { day_of_week: number; period_number: number }) => s.day_of_week === todayWday && s.period_number === 2
    );
    const hijackedOpen = await app.inject({
      method: "POST",
      url: "/api/v1/attendance/sessions/open/",
      payload: { timetable_session: v2P2.id, academic_date: today },
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(hijackedOpen.statusCode).toBe(403);

    // staff2 opens staff2's own P2 session; staff1 must NOT see staff2's session in GET /attendance/sessions/
    const staff2Open = await app.inject({
      method: "POST",
      url: "/api/v1/attendance/sessions/open/",
      payload: { timetable_session: v2P2.id, academic_date: today },
      headers: authHeaderForUser(f.staff2.user.id),
    });
    expect(staff2Open.statusCode).toBe(200);
    const staff1SessList = await app.inject({
      method: "GET",
      url: `/api/v1/attendance/sessions/?academic_date=${today}`,
      headers: authHeaderForUser(f.staff1.user.id),
    });
    expect(staff1SessList.statusCode).toBe(200);
    expect(
      staff1SessList.json().results.some((r: { id: string }) => r.id === staff2Open.json().id)
    ).toBe(false);
  });
});
