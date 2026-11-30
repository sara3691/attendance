import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { AuditAction, recordAuditLog } from "../src/modules/audit/audit.service.js";
import { createUserWithRole, MAX_FAILED_LOGIN_ATTEMPTS } from "../src/modules/accounts/auth.service.js";
import { RoleChoices } from "../src/modules/accounts/permissions.js";
import { authHeaderForUser, CookieClient, createStaffWithUser, resetDatabase } from "./helpers.js";

describe("Phase 1 & 7: Auth, Session/Cookies, Permissions, Rate Limit & Password Reset", () => {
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

  it("hashes password with Argon2id and checks health probes", async () => {
    const user = await createUserWithRole({
      email: "argon@gtu.edu",
      username: "argonuser",
      full_name: "Argon User",
      password: "StrongPassword!123",
    });
    expect(user.password.startsWith("$argon2id$")).toBe(true);

    const live = await app.inject({ method: "GET", url: "/api/v1/health/live/" });
    expect(live.statusCode).toBe(200);
    expect(live.json().status).toBe("ok");

    const ready = await app.inject({ method: "GET", url: "/api/v1/health/ready/" });
    expect(ready.statusCode).toBe(200);
    expect(ready.json().database).toBe("connected");
  });

  it("enforces authentication, session cookies, CSRF, lockout, password change, and logout cookie clear", async () => {
    await createUserWithRole({
      email: "admin@gtu.edu",
      username: "univadmin",
      full_name: "Univ Admin",
      password: "StrongPassword!123",
      role: RoleChoices.UNIVERSITY_ADMIN,
    });

    // Unauthenticated denied
    const unauth = await app.inject({ method: "GET", url: "/api/v1/auth/me/" });
    expect(unauth.statusCode).toBe(401);

    // CSRF required on session POST
    const client = new CookieClient(app);
    const csrf = await client.inject({ method: "GET", url: "/api/v1/auth/csrf/" });
    expect(csrf.statusCode).toBe(200);
    expect(client.cookies.csrftoken).toBeTruthy();

    // Missing CSRF header rejected
    const badCsrf = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login/",
      payload: { identifier: "univadmin", password: "StrongPassword!123" },
      headers: { cookie: `csrftoken=${client.cookies.csrftoken}` },
    });
    expect(badCsrf.statusCode).toBe(403);

    // Untrusted Origin rejected even with matching CSRF token
    const badOrigin = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login/",
      payload: { identifier: "univadmin", password: "StrongPassword!123" },
      headers: {
        cookie: `csrftoken=${client.cookies.csrftoken}`,
        "x-csrftoken": client.cookies.csrftoken!,
        origin: "https://evil.example",
      },
    });
    expect(badOrigin.statusCode).toBe(403);

    // Valid login sets HttpOnly sessionid and rotated csrftoken
    const loginRes = await client.inject({
      method: "POST",
      url: "/api/v1/auth/login/",
      payload: { identifier: "univadmin", password: "StrongPassword!123" },
    });
    expect(loginRes.statusCode).toBe(200);
    expect(loginRes.json().roles).toContain("UNIVERSITY_ADMIN");
    expect(client.cookies.sessionid).toBeTruthy();

    // Change password preserves active session
    const pwRes = await client.inject({
      method: "POST",
      url: "/api/v1/auth/change-password/",
      payload: {
        current_password: "StrongPassword!123",
        new_password: "UpdatedPassword!789",
      },
    });
    expect(pwRes.statusCode).toBe(200);
    const meAfterPw = await client.inject({ method: "GET", url: "/api/v1/auth/me/" });
    expect(meAfterPw.statusCode).toBe(200);

    // Logout clears sessionid & csrftoken cookies
    const logoutRes = await client.inject({ method: "POST", url: "/api/v1/auth/logout/" });
    expect(logoutRes.statusCode).toBe(200);
    expect(client.cookies.sessionid).toBeUndefined();
    const afterLogoutMe = await client.inject({ method: "GET", url: "/api/v1/auth/me/" });
    expect(afterLogoutMe.statusCode).toBe(401);

    // Account lockout after 5 failures
    for (let i = 0; i < MAX_FAILED_LOGIN_ATTEMPTS; i++) {
      await client.inject({ method: "GET", url: "/api/v1/auth/csrf/" });
      await client.inject({
        method: "POST",
        url: "/api/v1/auth/login/",
        payload: { identifier: "univadmin", password: "WrongPassword!000" },
      });
    }
    const lockedRes = await client.inject({
      method: "POST",
      url: "/api/v1/auth/login/",
      payload: { identifier: "univadmin", password: "UpdatedPassword!789" },
    });
    expect(lockedRes.statusCode).toBe(401);
    expect(lockedRes.json().error.message).toMatch(/temporarily locked/i);
  });

  it("supports JWT obtain, refresh rotation, and blacklisting", async () => {
    await createUserWithRole({
      email: "jwt@gtu.edu",
      username: "jwtuser",
      full_name: "JWT User",
      password: "StrongPassword!123",
    });

    const tok = await app.inject({
      method: "POST",
      url: "/api/v1/auth/token/",
      payload: { username: "jwtuser", password: "StrongPassword!123" },
    });
    expect(tok.statusCode).toBe(200);
    const { access, refresh } = tok.json();

    const me = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me/",
      headers: { authorization: `Bearer ${access}` },
    });
    expect(me.statusCode).toBe(200);

    const ref = await app.inject({
      method: "POST",
      url: "/api/v1/auth/token/refresh/",
      payload: { refresh },
    });
    expect(ref.statusCode).toBe(200);
    expect(ref.json().refresh).not.toBe(refresh);

    // Old refresh token is blacklisted
    const reuse = await app.inject({
      method: "POST",
      url: "/api/v1/auth/token/refresh/",
      payload: { refresh },
    });
    expect(reuse.statusCode).toBe(401);

    // JWT token endpoint enforces lockout after 5 failed attempts
    for (let i = 0; i < MAX_FAILED_LOGIN_ATTEMPTS; i++) {
      const badTok = await app.inject({
        method: "POST",
        url: "/api/v1/auth/token/",
        payload: { username: "jwtuser", password: "WrongPassword!000" },
      });
      expect(badTok.statusCode).toBe(401);
    }
    const lockedTok = await app.inject({
      method: "POST",
      url: "/api/v1/auth/token/",
      payload: { username: "jwtuser", password: "StrongPassword!123" },
    });
    expect(lockedTok.statusCode).toBe(401);
    expect(lockedTok.json().error.message).toMatch(/temporarily locked/i);
  });

  it("enforces login rate limiting", async () => {
    const client = new CookieClient(app);
    await client.inject({ method: "GET", url: "/api/v1/auth/csrf/" });
    let lastStatus = 0;
    for (let i = 0; i < 12; i++) {
      const res = await client.inject({
        method: "POST",
        url: "/api/v1/auth/login/",
        payload: { identifier: "nobody", password: "bad" },
      });
      lastStatus = res.statusCode;
      if (lastStatus === 429) {
        expect(res.json().error.code).toBe("RATE_LIMIT_EXCEEDED");
        break;
      }
    }
    expect(lastStatus).toBe(429);
  });

  it("supports staff password reset, unlocks account, enforces scope, and isolates audit logs", async () => {
    const univA = await prisma.university.create({ data: { name: "Univ A", code: "UA" } });
    const univB = await prisma.university.create({ data: { name: "Univ B", code: "UB" } });
    const deptCS = await prisma.department.create({
      data: { university_id: univA.id, name: "CS", code: "CS" },
    });
    const deptEC = await prisma.department.create({
      data: { university_id: univA.id, name: "EC", code: "EC" },
    });

    const csAdmin = await createUserWithRole({
      email: "csadmin@ua.edu",
      username: "csadmin",
      full_name: "CS Admin",
      password: "StrongPassword!123",
      role: RoleChoices.DEPARTMENT_ADMIN,
      university_id: univA.id,
      department_id: deptCS.id,
    });
    const univAdminA = await createUserWithRole({
      email: "ua@ua.edu",
      username: "ua_a",
      full_name: "UA A",
      password: "StrongPassword!123",
      role: RoleChoices.UNIVERSITY_ADMIN,
      university_id: univA.id,
    });
    const univAdminB = await createUserWithRole({
      email: "ub@ub.edu",
      username: "ua_b",
      full_name: "UA B",
      password: "StrongPassword!123",
      role: RoleChoices.UNIVERSITY_ADMIN,
      university_id: univB.id,
    });

    const staffCS = await createStaffWithUser({
      email: "s1@ua.edu",
      username: "staff1",
      full_name: "Staff One",
      password: "OldPassword!123",
      universityId: univA.id,
      departmentId: deptCS.id,
      employee_code: "EMP1",
    });
    const staffEC = await createStaffWithUser({
      email: "s2@ua.edu",
      username: "staff2",
      full_name: "Staff Two",
      password: "OldPassword!123",
      universityId: univA.id,
      departmentId: deptEC.id,
      employee_code: "EMP2",
    });

    // Lock staffCS account
    await prisma.user.update({
      where: { id: staffCS.user.id },
      data: { failed_login_attempts: 5, locked_until: new Date(Date.now() + 600_000) },
    });

    // Staff cannot reset password
    const denied = await app.inject({
      method: "POST",
      url: `/api/v1/staff/${staffCS.staff.id}/reset-password/`,
      payload: { new_password: "NewPassword!999" },
      headers: authHeaderForUser(staffCS.user.id),
    });
    expect(denied.statusCode).toBe(403);

    // Cross-department admin cannot reset EC staff
    const crossDept = await app.inject({
      method: "POST",
      url: `/api/v1/staff/${staffEC.staff.id}/reset-password/`,
      payload: { new_password: "NewPassword!999" },
      headers: authHeaderForUser(csAdmin.id),
    });
    expect([403, 404]).toContain(crossDept.statusCode);

    // Same-dept admin resets password and unlocks account
    const resetOk = await app.inject({
      method: "POST",
      url: `/api/v1/staff/${staffCS.staff.id}/reset-password/`,
      payload: { new_password: "NewPassword!999", reason: "Forgot password" },
      headers: authHeaderForUser(csAdmin.id),
    });
    expect(resetOk.statusCode).toBe(200);

    const updatedUser = await prisma.user.findUniqueOrThrow({ where: { id: staffCS.user.id } });
    expect(updatedUser.failed_login_attempts).toBe(0);
    expect(updatedUser.locked_until).toBeNull();

    // Staff colleagues endpoint returns UA staff only
    const colRes = await app.inject({
      method: "GET",
      url: "/api/v1/staff/colleagues/",
      headers: authHeaderForUser(staffCS.user.id),
    });
    expect(colRes.statusCode).toBe(200);
    expect(colRes.json().map((c: { employee_code: string }) => c.employee_code)).toEqual([
      "EMP1",
      "EMP2",
    ]);

    // Scoped university admin cannot view Univ B audit logs
    await recordAuditLog({
      actorId: univAdminB.id,
      action: AuditAction.CREATE,
      entityType: "SecretUnivB",
      entityId: "123",
    });
    const auditRes = await app.inject({
      method: "GET",
      url: "/api/v1/audit-logs/",
      headers: authHeaderForUser(univAdminA.id),
    });
    expect(auditRes.statusCode).toBe(200);
    const entities = auditRes.json().results.map((r: { entity_type: string }) => r.entity_type);
    expect(entities).not.toContain("SecretUnivB");
  });

  it("filters student enrollments by status query parameter", async () => {
    const univ = await prisma.university.create({ data: { name: "Enroll Univ", code: "ENU" } });
    const dept = await prisma.department.create({
      data: { university_id: univ.id, name: "CS", code: "CS" },
    });
    const admin = await createUserWithRole({
      email: "enadmin@enu.edu",
      username: "enadmin",
      full_name: "En Admin",
      password: "StrongPassword!123",
      role: RoleChoices.DEPARTMENT_ADMIN,
      university_id: univ.id,
      department_id: dept.id,
    });
    const ay = await prisma.academicYear.create({
      data: {
        university_id: univ.id,
        name: "2025-2026",
        start_date: "2025-07-01",
        end_date: "2026-05-31",
        is_current: true,
      },
    });
    const sem = await prisma.semester.create({
      data: {
        academic_year_id: ay.id,
        name: "Sem 1",
        number: 1,
        start_date: "2025-07-01",
        end_date: "2025-12-31",
        is_current: true,
      },
    });
    const course = await prisma.course.create({
      data: { department_id: dept.id, name: "BSc CS", code: "BSCCS" },
    });
    const cls = await prisma.classSection.create({
      data: { course_id: course.id, semester_id: sem.id, name: "A" },
    });
    const s1 = await prisma.student.create({
      data: {
        university_id: univ.id,
        department_id: dept.id,
        registration_number: "REG001",
        full_name: "Active Student",
        metadata: {},
      },
    });
    const s2 = await prisma.student.create({
      data: {
        university_id: univ.id,
        department_id: dept.id,
        registration_number: "REG002",
        full_name: "Inactive Student",
        metadata: {},
      },
    });
    await prisma.studentEnrollment.createMany({
      data: [
        {
          student_id: s1.id,
          academic_year_id: ay.id,
          semester_id: sem.id,
          course_id: course.id,
          class_section_id: cls.id,
          roll_number: "01",
          status: "ACTIVE",
        },
        {
          student_id: s2.id,
          academic_year_id: ay.id,
          semester_id: sem.id,
          course_id: course.id,
          class_section_id: cls.id,
          roll_number: "02",
          status: "WITHDRAWN",
        },
      ],
    });

    const activeRes = await app.inject({
      method: "GET",
      url: "/api/v1/students/enrollments/?status=ACTIVE",
      headers: authHeaderForUser(admin.id),
    });
    expect(activeRes.statusCode).toBe(200);
    const activeBody = activeRes.json();
    expect(activeBody.results).toHaveLength(1);
    expect(activeBody.results[0].student_full_name).toBe("Active Student");
    expect(activeBody.results[0].status).toBe("ACTIVE");
  });
});
