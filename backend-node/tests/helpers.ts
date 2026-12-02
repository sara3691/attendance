import type { FastifyInstance } from "fastify";
import { env } from "../src/config/env.js";
import { ensureDatabaseIndexes, prisma } from "../src/db/prisma.js";
import { createUserWithRole, issueJwtPair } from "../src/modules/accounts/auth.service.js";
import { RoleChoices } from "../src/modules/accounts/permissions.js";

export async function resetDatabase() {
  if (!env.databaseUrl.startsWith("file:") && process.env.ALLOW_REMOTE_TEST_RESET !== "true") {
    throw new Error(`Refusing to run resetDatabase() against non-SQLite DB: ${env.databaseUrl}`);
  }
  await ensureDatabaseIndexes();
  // Delete in child-to-parent order to satisfy FK RESTRICT constraints on SQLite & Postgres
  await prisma.auditLog.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.markCorrectionLog.deleteMany();
  await prisma.finalizedResult.deleteMany();
  await prisma.studentTestMark.deleteMany();
  await prisma.assessmentTest.deleteMany();
  await prisma.internalAssessmentCycle.deleteMany();
  await prisma.ruleAssignment.deleteMany();
  await prisma.ruleVersion.deleteMany();
  await prisma.academicRule.deleteMany();
  await prisma.attendanceCorrectionLog.deleteMany();
  await prisma.studentAttendance.deleteMany();
  await prisma.attendanceSession.deleteMany();
  await prisma.substituteApproval.deleteMany();
  await prisma.substituteRequest.deleteMany();
  await prisma.holiday.deleteMany();
  await prisma.leaveRequest.deleteMany();
  await prisma.saturdayOverride.deleteMany();
  await prisma.timetableSession.deleteMany();
  await prisma.timetableVersion.deleteMany();
  await prisma.periodTemplate.deleteMany();
  await prisma.timetableConfiguration.deleteMany();
  await prisma.excelImportJob.deleteMany();
  await prisma.staffSubjectAssignment.deleteMany();
  await prisma.subject.deleteMany();
  await prisma.studentEnrollmentRequest.deleteMany();
  await prisma.studentEnrollment.deleteMany();
  await prisma.student.deleteMany();
  await prisma.staffProfile.deleteMany();
  await prisma.classSection.deleteMany();
  await prisma.semester.deleteMany();
  await prisma.academicYear.deleteMany();
  await prisma.course.deleteMany();
  await prisma.department.deleteMany();
  await prisma.university.deleteMany();
  await prisma.blacklistedToken.deleteMany();
  await prisma.userSession.deleteMany();
  await prisma.roleAssignment.deleteMany();
  await prisma.user.deleteMany();
}

export function authHeaderForUser(userId: string) {
  const { access } = issueJwtPair(userId);
  return { authorization: `Bearer ${access}` };
}

export async function createStaffWithUser(opts: {
  email: string;
  username: string;
  full_name: string;
  password: string;
  universityId: string;
  departmentId: string;
  employee_code: string;
  role?: string;
}) {
  const user = await createUserWithRole({
    email: opts.email,
    username: opts.username,
    full_name: opts.full_name,
    password: opts.password,
    role: opts.role || RoleChoices.TEACHING_STAFF,
    university_id: opts.universityId,
    department_id: opts.departmentId,
  });
  const staff = await prisma.staffProfile.create({
    data: {
      user_id: user.id,
      university_id: opts.universityId,
      department_id: opts.departmentId,
      employee_code: opts.employee_code.toUpperCase(),
    },
  });
  return { user, staff };
}

export class CookieClient {
  cookies: Record<string, string> = {};

  constructor(private app: FastifyInstance) {}

  private absorbCookies(headers: Record<string, unknown>) {
    const raw = headers["set-cookie"];
    const arr = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
    for (const item of arr) {
      const [pair] = item.split(";");
      if (!pair) continue;
      const eqIdx = pair.indexOf("=");
      if (eqIdx === -1) continue;
      const name = pair.slice(0, eqIdx).trim();
      const val = pair.slice(eqIdx + 1).trim();
      if (!val) delete this.cookies[name];
      else this.cookies[name] = val;
    }
  }

  private cookieHeader(): string {
    return Object.entries(this.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }

  async inject(opts: {
    method: "GET" | "POST" | "PATCH" | "DELETE";
    url: string;
    payload?: unknown;
    headers?: Record<string, string>;
  }) {
    const headers: Record<string, string> = { ...(opts.headers || {}) };
    const cookieStr = this.cookieHeader();
    if (cookieStr) headers.cookie = cookieStr;
    if (opts.method !== "GET" && this.cookies.csrftoken && !headers["x-csrftoken"]) {
      headers["x-csrftoken"] = this.cookies.csrftoken;
    }

    const res = await this.app.inject({
      method: opts.method,
      url: opts.url,
      payload: opts.payload as Record<string, unknown> | undefined,
      headers,
    });
    this.absorbCookies(res.headers as Record<string, unknown>);
    return res;
  }
}
