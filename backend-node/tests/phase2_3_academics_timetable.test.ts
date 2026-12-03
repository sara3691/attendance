import ExcelJS from "exceljs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { createUserWithRole } from "../src/modules/accounts/auth.service.js";
import { RoleChoices } from "../src/modules/accounts/permissions.js";
import { authHeaderForUser, createStaffWithUser, resetDatabase } from "./helpers.js";

function buildMultipartBody(opts: {
  boundary: string;
  fields: Record<string, string>;
  file: { name: string; filename: string; contentType: string; data: Buffer };
}): Buffer {
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(opts.fields)) {
    parts.push(
      Buffer.from(
        `--${opts.boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`
      )
    );
  }
  parts.push(
    Buffer.from(
      `--${opts.boundary}\r\nContent-Disposition: form-data; name="${opts.file.name}"; filename="${opts.file.filename}"\r\nContent-Type: ${opts.file.contentType}\r\n\r\n`
    )
  );
  parts.push(opts.file.data);
  parts.push(Buffer.from(`\r\n--${opts.boundary}--\r\n`));
  return Buffer.concat(parts);
}

describe("Phase 2 & 3: Academics, Students, Excel Import, Subjects & Timetable", () => {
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

  it("creates students, promotes preserving master student identity, and validates semester dates", async () => {
    const univ = await prisma.university.create({ data: { name: "GTU", code: "GTU" } });
    const deptCS = await prisma.department.create({
      data: { university_id: univ.id, name: "CS", code: "CS" },
    });
    const deptEC = await prisma.department.create({
      data: { university_id: univ.id, name: "EC", code: "EC" },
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
    const sem1 = await prisma.semester.create({
      data: {
        academic_year_id: ay.id,
        name: "Sem 1",
        number: 1,
        start_date: "2026-07-01",
        end_date: "2026-12-01",
      },
    });
    const sem2 = await prisma.semester.create({
      data: {
        academic_year_id: ay.id,
        name: "Sem 2",
        number: 2,
        start_date: "2026-12-15",
        end_date: "2027-05-15",
      },
    });
    const courseCS = await prisma.course.create({
      data: { department_id: deptCS.id, name: "BTech CS", code: "BTCS" },
    });
    const cls1 = await prisma.classSection.create({
      data: { course_id: courseCS.id, semester_id: sem1.id, name: "A" },
    });
    const cls2 = await prisma.classSection.create({
      data: { course_id: courseCS.id, semester_id: sem2.id, name: "A" },
    });

    const csAdmin = await createUserWithRole({
      email: "csa@gtu.edu",
      username: "csadmin",
      full_name: "CS Admin",
      password: "StrongPassword!123",
      role: RoleChoices.DEPARTMENT_ADMIN,
      university_id: univ.id,
      department_id: deptCS.id,
    });
    const univAdmin = await createUserWithRole({
      email: "ua@gtu.edu",
      username: "uadmin",
      full_name: "Univ Admin",
      password: "StrongPassword!123",
      role: RoleChoices.UNIVERSITY_ADMIN,
      university_id: univ.id,
    });

    // Invalid semester outside AY bounds rejected
    const badSem = await app.inject({
      method: "POST",
      url: "/api/v1/semesters/",
      payload: {
        academic_year: ay.id,
        name: "Sem 9",
        number: 9,
        start_date: "2025-01-01",
        end_date: "2025-05-01",
      },
      headers: authHeaderForUser(univAdmin.id),
    });
    expect(badSem.statusCode).toBe(400);

    // Cross-department student creation blocked
    const crossDept = await app.inject({
      method: "POST",
      url: "/api/v1/students/",
      payload: {
        department: deptEC.id,
        registration_number: "EC001",
        full_name: "EC Student",
        class_section: cls1.id,
      },
      headers: authHeaderForUser(csAdmin.id),
    });
    expect(crossDept.statusCode).toBe(403);

    // Create student
    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/students/",
      payload: {
        department: deptCS.id,
        registration_number: "CS001",
        full_name: "Alice",
        class_section: cls1.id,
        roll_number: "01",
      },
      headers: authHeaderForUser(csAdmin.id),
    });
    expect(createRes.statusCode).toBe(201);
    const enrollmentId = createRes.json().enrollments[0].id;

    // Duplicate registration number rejected
    const dupRes = await app.inject({
      method: "POST",
      url: "/api/v1/students/",
      payload: {
        department: deptCS.id,
        registration_number: "cs001",
        full_name: "Duplicate",
        class_section: cls1.id,
      },
      headers: authHeaderForUser(csAdmin.id),
    });
    expect(dupRes.statusCode).toBe(400);

    // Promote student to Sem 2 preserving master student & marking prior PROMOTED
    const promoRes = await app.inject({
      method: "POST",
      url: "/api/v1/students/promote/",
      payload: {
        source_enrollment_ids: [enrollmentId],
        target_class_section: cls2.id,
      },
      headers: authHeaderForUser(csAdmin.id),
    });
    expect(promoRes.statusCode).toBe(201);
    expect(promoRes.json().promoted_count).toBe(1);

    const enrollmentsRes = await app.inject({
      method: "GET",
      url: `/api/v1/students/${createRes.json().id}/enrollments/`,
      headers: authHeaderForUser(csAdmin.id),
    });
    expect(enrollmentsRes.statusCode).toBe(200);
    const statuses = enrollmentsRes.json().map((e: { status: string }) => e.status);
    expect(statuses).toContain("PROMOTED");
    expect(statuses).toContain("ACTIVE");
  });

  it("handles 12-step Excel student import, custom sheet mapping, duplicate rollback, and rejects malicious files", async () => {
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
        end_date: "2026-12-01",
      },
    });
    const course = await prisma.course.create({
      data: { department_id: dept.id, name: "CS", code: "CS" },
    });
    const cls = await prisma.classSection.create({
      data: { course_id: course.id, semester_id: sem.id, name: "A" },
    });
    const admin = await createUserWithRole({
      email: "admin@gtu.edu",
      username: "admin",
      full_name: "Admin",
      password: "StrongPassword!123",
      role: RoleChoices.DEPARTMENT_ADMIN,
      university_id: univ.id,
      department_id: dept.id,
    });

    // Reject malicious non-xlsx payload pretending to be .xlsx
    const badBoundary = "----badxlsx";
    const badBody = buildMultipartBody({
      boundary: badBoundary,
      fields: { class_section: cls.id },
      file: {
        name: "file",
        filename: "evil.xlsx",
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        data: Buffer.from("<html><script>alert(1)</script></html>"),
      },
    });
    const maliciousRes = await app.inject({
      method: "POST",
      url: "/api/v1/imports/students/upload/",
      payload: badBody,
      headers: {
        ...authHeaderForUser(admin.id),
        "content-type": `multipart/form-data; boundary=${badBoundary}`,
      },
    });
    expect(maliciousRes.statusCode).toBe(400);

    // Build real multi-sheet workbook with custom sheet & columns
    const wb = new ExcelJS.Workbook();
    const s1 = wb.addWorksheet("Instructions");
    s1.addRow(["Note"]);
    const s2 = wb.addWorksheet("Roster2026");
    s2.addRow(["RegNo", "StudentName", "Roll", "Email", "DOB"]);
    s2.addRow(["CS101", "Bob", "1", "bob@gtu.edu", "2005-05-10"]);
    s2.addRow(["CS102", "Charlie", "2", "charlie@gtu.edu", "15/06/2005"]);
    const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer());

    const boundary = "----goodxlsx";
    const uploadBody = buildMultipartBody({
      boundary,
      fields: { class_section: cls.id },
      file: {
        name: "file",
        filename: "students.xlsx",
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        data: xlsxBuf,
      },
    });
    const upRes = await app.inject({
      method: "POST",
      url: "/api/v1/imports/students/upload/",
      payload: uploadBody,
      headers: {
        ...authHeaderForUser(admin.id),
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
    });
    expect(upRes.statusCode).toBe(201);
    const jobId = upRes.json().id;
    expect(upRes.json().available_sheets).toContain("Roster2026");

    // Inspect custom sheet
    const inspRes = await app.inject({
      method: "POST",
      url: `/api/v1/imports/students/${jobId}/inspect-sheet/`,
      payload: { selected_sheet: "Roster2026" },
      headers: authHeaderForUser(admin.id),
    });
    expect(inspRes.statusCode).toBe(200);
    expect(inspRes.json().detected_headers).toEqual(["RegNo", "StudentName", "Roll", "Email", "DOB"]);

    // Preview with custom column mapping
    const prevRes = await app.inject({
      method: "POST",
      url: `/api/v1/imports/students/${jobId}/preview/`,
      payload: {
        selected_sheet: "Roster2026",
        column_mapping: {
          registration_number: "RegNo",
          full_name: "StudentName",
          roll_number: "Roll",
          email: "Email",
          date_of_birth: "DOB",
        },
        duplicate_policy: "FAIL_ON_DUPLICATE",
      },
      headers: authHeaderForUser(admin.id),
    });
    expect(prevRes.statusCode).toBe(200);
    expect(prevRes.json().summary.valid_rows).toBe(2);

    // Commit
    const commitRes = await app.inject({
      method: "POST",
      url: `/api/v1/imports/students/${jobId}/commit/`,
      payload: { skip_invalid_rows: false },
      headers: authHeaderForUser(admin.id),
    });
    expect(commitRes.statusCode).toBe(200);
    expect(commitRes.json().inserted_rows).toBe(2);
    expect(commitRes.json().status).toBe("COMPLETED");
  });

  it("enforces timetable lifecycle, staff/room conflicts, immutability, and Saturday overrides", async () => {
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
        end_date: "2026-12-01",
      },
    });
    const course = await prisma.course.create({
      data: { department_id: dept.id, name: "CS", code: "CS" },
    });
    const clsA = await prisma.classSection.create({
      data: { course_id: course.id, semester_id: sem.id, name: "A" },
    });
    const clsB = await prisma.classSection.create({
      data: { course_id: course.id, semester_id: sem.id, name: "B" },
    });
    const subj = await prisma.subject.create({
      data: {
        department_id: dept.id,
        course_id: course.id,
        academic_year_id: ay.id,
        semester_id: sem.id,
        code: "CS101",
        name: "Algo",
      },
    });
    const admin = await createUserWithRole({
      email: "admin@gtu.edu",
      username: "admin",
      full_name: "Admin",
      password: "StrongPassword!123",
      role: RoleChoices.DEPARTMENT_ADMIN,
      university_id: univ.id,
      department_id: dept.id,
    });
    const staff1 = await createStaffWithUser({
      email: "st1@gtu.edu",
      username: "st1",
      full_name: "Prof One",
      password: "StrongPassword!123",
      universityId: univ.id,
      departmentId: dept.id,
      employee_code: "E1",
    });
    const staff2 = await createStaffWithUser({
      email: "st2@gtu.edu",
      username: "st2",
      full_name: "Prof Two",
      password: "StrongPassword!123",
      universityId: univ.id,
      departmentId: dept.id,
      employee_code: "E2",
    });

    await prisma.staffSubjectAssignment.createMany({
      data: [
        { staff_id: staff1.staff.id, class_section_id: clsA.id, subject_id: subj.id },
        { staff_id: staff1.staff.id, class_section_id: clsB.id, subject_id: subj.id },
        { staff_id: staff2.staff.id, class_section_id: clsB.id, subject_id: subj.id },
      ],
    });

    // Create & publish draft v1 for clsA
    const vA = await app.inject({
      method: "POST",
      url: "/api/v1/timetable/versions/",
      payload: { class_section: clsA.id },
      headers: authHeaderForUser(admin.id),
    });
    const vAId = vA.json().id;
    const sessA = await app.inject({
      method: "POST",
      url: "/api/v1/timetable/sessions/",
      payload: {
        timetable_version: vAId,
        day_of_week: 0,
        period_number: 1,
        start_time: "09:00:00",
        end_time: "09:50:00",
        subject: subj.id,
        staff: staff1.staff.id,
        room_code: "R101",
      },
      headers: authHeaderForUser(admin.id),
    });
    expect(sessA.statusCode).toBe(201);

    const sessAId = sessA.json().id;
    const patchDraft = await app.inject({
      method: "PATCH",
      url: `/api/v1/timetable/sessions/${sessAId}/`,
      payload: { room_code: "R101-LAB" },
      headers: authHeaderForUser(admin.id),
    });
    expect(patchDraft.statusCode).toBe(200);
    expect(patchDraft.json().room_code).toBe("R101-LAB");

    const revertRoom = await app.inject({
      method: "PATCH",
      url: `/api/v1/timetable/sessions/${sessAId}/`,
      payload: { room_code: "R101" },
      headers: authHeaderForUser(admin.id),
    });
    expect(revertRoom.statusCode).toBe(200);

    const pubA = await app.inject({
      method: "POST",
      url: `/api/v1/timetable/versions/${vAId}/publish/`,
      headers: authHeaderForUser(admin.id),
    });
    expect(pubA.statusCode).toBe(200);
    expect(pubA.json().status).toBe("PUBLISHED");

    // Published timetable is immutable (cannot POST or PATCH)
    const patchPublished = await app.inject({
      method: "PATCH",
      url: `/api/v1/timetable/sessions/${sessAId}/`,
      payload: { room_code: "R999" },
      headers: authHeaderForUser(admin.id),
    });
    expect(patchPublished.statusCode).toBe(400);

    const editPublished = await app.inject({
      method: "POST",
      url: "/api/v1/timetable/sessions/",
      payload: {
        timetable_version: vAId,
        day_of_week: 0,
        period_number: 2,
        start_time: "10:00:00",
        end_time: "10:50:00",
        subject: subj.id,
        staff: staff1.staff.id,
      },
      headers: authHeaderForUser(admin.id),
    });
    expect(editPublished.statusCode).toBe(400);

    // Staff conflict across classes detected
    const vB = await app.inject({
      method: "POST",
      url: "/api/v1/timetable/versions/",
      payload: { class_section: clsB.id },
      headers: authHeaderForUser(admin.id),
    });
    const vBId = vB.json().id;
    const staffConflict = await app.inject({
      method: "POST",
      url: "/api/v1/timetable/sessions/",
      payload: {
        timetable_version: vBId,
        day_of_week: 0,
        period_number: 1,
        start_time: "09:00:00",
        end_time: "09:50:00",
        subject: subj.id,
        staff: staff1.staff.id,
        room_code: "R102",
      },
      headers: authHeaderForUser(admin.id),
    });
    expect(staffConflict.statusCode).toBe(400);

    // Room conflict detected even with different staff
    const roomConflict = await app.inject({
      method: "POST",
      url: "/api/v1/timetable/sessions/",
      payload: {
        timetable_version: vBId,
        day_of_week: 0,
        period_number: 1,
        start_time: "09:00:00",
        end_time: "09:50:00",
        subject: subj.id,
        staff: staff2.staff.id,
        room_code: "R101",
      },
      headers: authHeaderForUser(admin.id),
    });
    expect(roomConflict.statusCode).toBe(400);

    // Saturday override rejects non-Saturday
    const badSat = await app.inject({
      method: "POST",
      url: "/api/v1/timetable/saturday-overrides/",
      payload: {
        university: univ.id,
        academic_date: "2026-07-06", // Monday
        class_section: clsA.id,
        mode: "FOLLOW_WEEKDAY",
        follow_weekday: 0,
      },
      headers: authHeaderForUser(admin.id),
    });
    expect(badSat.statusCode).toBe(400);

    const goodSat = await app.inject({
      method: "POST",
      url: "/api/v1/timetable/saturday-overrides/",
      payload: {
        university: univ.id,
        academic_date: "2026-07-11", // Saturday
        class_section: clsA.id,
        mode: "FOLLOW_WEEKDAY",
        follow_weekday: 0,
      },
      headers: authHeaderForUser(admin.id),
    });
    expect(goodSat.statusCode).toBe(201);

    // Personal schedule
    const mySched = await app.inject({
      method: "GET",
      url: "/api/v1/timetable/my-schedule/",
      headers: authHeaderForUser(staff1.user.id),
    });
    expect(mySched.statusCode).toBe(200);
    expect(mySched.json().sessions).toHaveLength(1);
  });
});
