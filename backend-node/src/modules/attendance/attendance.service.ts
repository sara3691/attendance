import type { FastifyRequest } from "fastify";
import { getUniversityToday } from "../../common/timezone.js";
import { PermissionDeniedError, ValidationError } from "../../common/errors.js";
import { prisma } from "../../db/prisma.js";
import {
  getScopedDepartmentIds,
  getScopedUniversityIds,
  getUserRoles,
  RoleChoices,
  type AuthenticatedUser,
} from "../accounts/permissions.js";
import { AuditAction, recordAuditLog } from "../audit/audit.service.js";
import { getApplicableHoliday } from "../holidays/holidays.service.js";
import { hasValidSubstituteApproval } from "../substitutions/substitutions.service.js";

async function authorizeSessionMarker(opts: {
  user: AuthenticatedUser;
  timetableSession: {
    id: string;
    staff_id: string | null;
    subject_id: string | null;
    timetable_version: {
      class_section_id: string;
      class_section: { course: { department_id: string; department: { university_id: string } } };
    };
  };
  academicDate: string;
}) {
  const roles = getUserRoles(opts.user);
  const course = opts.timetableSession.timetable_version.class_section.course;
  const dept = course.department;

  if (roles.has(RoleChoices.SUPER_ADMIN) || roles.has(RoleChoices.UNIVERSITY_ADMIN)) {
    const univIds = getScopedUniversityIds(opts.user);
    if (univIds !== null && !univIds.has(dept.university_id)) {
      throw new PermissionDeniedError("Cannot manage attendance for another university.");
    }
    const sp = await prisma.staffProfile.findFirst({ where: { user_id: opts.user.id } });
    return { staffProfile: sp, subApproval: null };
  }

  if (roles.has(RoleChoices.DEPARTMENT_ADMIN)) {
    const deptIds = getScopedDepartmentIds(opts.user);
    if (deptIds === null || deptIds.has(course.department_id)) {
      const sp = await prisma.staffProfile.findFirst({ where: { user_id: opts.user.id } });
      return { staffProfile: sp, subApproval: null };
    }
  }

  const staffProfile = await prisma.staffProfile.findFirst({
    where: { user_id: opts.user.id, is_active: true, is_deleted: false },
  });
  if (!staffProfile) {
    throw new PermissionDeniedError("No active staff profile found for your account.");
  }

  const directMatch = opts.timetableSession.staff_id === staffProfile.id;
  const assignedMatch = opts.timetableSession.subject_id
    ? Boolean(
        await prisma.staffSubjectAssignment.findFirst({
          where: {
            staff_id: staffProfile.id,
            class_section_id: opts.timetableSession.timetable_version.class_section_id,
            subject_id: opts.timetableSession.subject_id,
            is_active: true,
            is_deleted: false,
          },
        })
      )
    : false;

  if (directMatch || assignedMatch) {
    return { staffProfile, subApproval: null };
  }

  const approval = await hasValidSubstituteApproval({
    staffProfileId: staffProfile.id,
    timetableSessionId: opts.timetableSession.id,
    academicDate: opts.academicDate,
  });
  if (approval) {
    return { staffProfile, subApproval: approval };
  }

  throw new PermissionDeniedError(
    "You are not assigned to this class and subject, nor do you have an approved substitute assignment for this session."
  );
}

export async function openAttendanceSession(opts: {
  timetableSessionId: string;
  user: AuthenticatedUser;
  academicDate?: string;
}) {
  const tt = await prisma.timetableSession.findUnique({
    where: { id: opts.timetableSessionId },
    include: {
      timetable_version: {
        include: {
          class_section: {
            include: { course: { include: { department: true } } },
          },
        },
      },
    },
  });
  if (!tt) throw new ValidationError("Timetable session not found.");
  if (tt.is_break || !tt.subject_id || !tt.staff_id) {
    throw new ValidationError("Cannot mark attendance for a break period.");
  }
  if (tt.timetable_version.status !== "PUBLISHED") {
    throw new ValidationError("Attendance can only be opened for a PUBLISHED timetable session.");
  }

  const targetDate = opts.academicDate || getUniversityToday();
  const cls = tt.timetable_version.class_section;

  const holiday = await getApplicableHoliday({
    universityId: cls.course.department.university_id,
    departmentId: cls.course.department_id,
    classSectionId: cls.id,
    targetDate,
    sessionStartTime: tt.start_time,
  });
  if (holiday) {
    throw new ValidationError(
      `Cannot open attendance on ${targetDate}: declared holiday '${holiday.title}' (${holiday.holiday_type}).`
    );
  }

  await authorizeSessionMarker({
    user: opts.user,
    timetableSession: {
      ...tt,
      timetable_version: {
        class_section_id: cls.id,
        class_section: {
          course: {
            department_id: cls.course.department_id,
            department: { university_id: cls.course.department.university_id },
          },
        },
      },
    },
    academicDate: targetDate,
  });

  return prisma.$transaction(async (tx) => {
    const existing = await tx.attendanceSession.findFirst({
      where: {
        class_section_id: cls.id,
        academic_date: targetDate,
        period_number: tt.period_number,
        status: { not: "CANCELLED" },
      },
    });
    if (existing) {
      if (existing.status === "SUBMITTED" || existing.status === "LOCKED") {
        throw new ValidationError(
          "Attendance for this class, date, and period has already been submitted."
        );
      }
      return existing.id;
    }

    const session = await tx.attendanceSession.create({
      data: {
        timetable_session_id: tt.id,
        timetable_version_id: tt.timetable_version_id,
        class_section_id: cls.id,
        subject_id: tt.subject_id!,
        scheduled_staff_id: tt.staff_id!,
        academic_date: targetDate,
        period_number: tt.period_number,
        start_time: tt.start_time,
        end_time: tt.end_time,
        status: "PENDING",
      },
    });

    const enrollments = await tx.studentEnrollment.findMany({
      where: { class_section_id: cls.id, status: "ACTIVE", is_deleted: false },
      orderBy: [{ roll_number: "asc" }, { student: { registration_number: "asc" } }],
      select: { id: true },
    });

    if (enrollments.length) {
      await tx.studentAttendance.createMany({
        data: enrollments.map((e) => ({
          attendance_session_id: session.id,
          student_enrollment_id: e.id,
          status: "PENDING",
        })),
      });
    }
    return session.id;
  });
}

export async function submitAttendanceSession(opts: {
  sessionId: string;
  records: Array<{ student_enrollment: string; status: string; remarks?: string }>;
  user: AuthenticatedUser;
  lockImmediately?: boolean;
  request?: FastifyRequest;
}) {
  if (!opts.records.length) {
    throw new ValidationError({ records: "Attendance records list cannot be empty." });
  }

  return prisma.$transaction(async (tx) => {
    const locked = await tx.attendanceSession.findUnique({
      where: { id: opts.sessionId },
      include: {
        timetable_session: {
          include: {
            timetable_version: {
              include: {
                class_section: {
                  include: { course: { include: { department: true } } },
                },
              },
            },
          },
        },
        records: true,
      },
    });
    if (!locked) throw new ValidationError("Attendance session not found.");
    if (locked.status !== "PENDING") {
      throw new ValidationError(
        `Duplicate or invalid submission: session is already ${locked.status}.`
      );
    }
    if (!locked.timetable_session) {
      throw new ValidationError(
        "Session has no linked timetable reference for marker authorization."
      );
    }

    const cls = locked.timetable_session.timetable_version.class_section;
    const { staffProfile, subApproval } = await authorizeSessionMarker({
      user: opts.user,
      timetableSession: {
        ...locked.timetable_session,
        timetable_version: {
          class_section_id: cls.id,
          class_section: {
            course: {
              department_id: cls.course.department_id,
              department: { university_id: cls.course.department.university_id },
            },
          },
        },
      },
      academicDate: locked.academic_date,
    });

    const recordMap = new Map(locked.records.map((r) => [r.student_enrollment_id, r]));
    const seen = new Set<string>();
    const groupedUpdates = new Map<string, { status: string; remarks: string; ids: string[] }>();

    for (const item of opts.records) {
      if (seen.has(item.student_enrollment)) {
        throw new ValidationError("Duplicate student_enrollment in attendance submission.");
      }
      seen.add(item.student_enrollment);
      const rec = recordMap.get(item.student_enrollment);
      if (!rec) {
        throw new ValidationError(
          `Student enrollment ${item.student_enrollment} is not part of this session roster.`
        );
      }
      const remarks = item.remarks ?? "";
      const key = `${item.status}::${remarks}`;
      const bucket = groupedUpdates.get(key) ?? { status: item.status, remarks, ids: [] };
      bucket.ids.push(rec.id);
      groupedUpdates.set(key, bucket);
    }

    const now = new Date();
    for (const bucket of groupedUpdates.values()) {
      await tx.studentAttendance.updateMany({
        where: { id: { in: bucket.ids } },
        data: {
          status: bucket.status,
          remarks: bucket.remarks,
          marked_by_id: opts.user.id,
          marked_at: now,
        },
      });
    }

    const nextStatus = opts.lockImmediately !== false ? "LOCKED" : "SUBMITTED";
    await tx.attendanceSession.update({
      where: { id: locked.id },
      data: {
        marked_by_staff_id: staffProfile?.id ?? null,
        submitted_at: now,
        status: nextStatus,
        ...(nextStatus === "LOCKED" ? { locked_at: now } : {}),
      },
    });

    if (subApproval) {
      await tx.substituteApproval.update({
        where: { id: subApproval.id },
        data: { is_used: true },
      });
    }

    await recordAuditLog({
      actorId: opts.user.id,
      action: AuditAction.CREATE,
      entityType: "AttendanceSession",
      entityId: locked.id,
      afterState: {
        status: nextStatus,
        academic_date: locked.academic_date,
        period_number: locked.period_number,
        records_submitted: opts.records.length,
        via_substitute: Boolean(subApproval),
      },
      request: opts.request,
      tx,
    });

    return locked.id;
  });
}

export async function correctAttendanceRecords(opts: {
  sessionId: string;
  corrections: Array<{ student_enrollment: string; status: string; remarks?: string }>;
  reason: string;
  actor: AuthenticatedUser;
  request?: FastifyRequest;
}) {
  const cleanReason = opts.reason.trim();
  if (!cleanReason) {
    throw new ValidationError({ reason: "A mandatory reason is required for attendance correction." });
  }

  return prisma.$transaction(async (tx) => {
    const locked = await tx.attendanceSession.findUnique({
      where: { id: opts.sessionId },
      include: { records: true },
    });
    if (!locked) throw new ValidationError("Attendance session not found.");
    if (locked.status === "CANCELLED") {
      throw new ValidationError("Cannot correct records of a CANCELLED session.");
    }

    const recordsMap = new Map(locked.records.map((r) => [r.student_enrollment_id, r]));
    const changes: Array<{ student_enrollment: string; from: string; to: string }> = [];
    const logsToCreate: Array<{
      student_attendance_id: string;
      previous_status: string;
      new_status: string;
      reason: string;
      corrected_by_id: string;
    }> = [];
    const updatePayloads: Array<{ id: string; status: string; remarks: string }> = [];

    for (const item of opts.corrections) {
      const rec = recordsMap.get(item.student_enrollment);
      if (!rec) {
        throw new ValidationError(
          `Student enrollment ${item.student_enrollment} not found in session.`
        );
      }
      if (rec.status === item.status) continue;

      logsToCreate.push({
        student_attendance_id: rec.id,
        previous_status: rec.status,
        new_status: item.status,
        reason: cleanReason,
        corrected_by_id: opts.actor.id,
      });
      updatePayloads.push({
        id: rec.id,
        status: item.status,
        remarks: item.remarks ?? rec.remarks,
      });
      changes.push({ student_enrollment: item.student_enrollment, from: rec.status, to: item.status });
    }

    if (logsToCreate.length > 0) {
      await tx.attendanceCorrectionLog.createMany({ data: logsToCreate });
      await Promise.all(
        updatePayloads.map((u) =>
          tx.studentAttendance.update({
            where: { id: u.id },
            data: { status: u.status, remarks: u.remarks },
          })
        )
      );
    }

    await recordAuditLog({
      actorId: opts.actor.id,
      action: AuditAction.CORRECT_ATTENDANCE,
      entityType: "AttendanceSession",
      entityId: locked.id,
      afterState: { changes },
      reason: cleanReason,
      request: opts.request,
      tx,
    });
    return locked.id;
  });
}

export async function cancelAttendanceSession(opts: {
  sessionId: string;
  reason: string;
  actor: AuthenticatedUser;
  request?: FastifyRequest;
}) {
  const cleanReason = opts.reason.trim();
  if (!cleanReason) {
    throw new ValidationError({ cancellation_reason: "Cancellation reason is required." });
  }

  return prisma.$transaction(async (tx) => {
    const locked = await tx.attendanceSession.findUnique({ where: { id: opts.sessionId } });
    if (!locked) throw new ValidationError("Attendance session not found.");
    if (locked.status === "CANCELLED") {
      throw new ValidationError("Session is already cancelled.");
    }
    const prevStatus = locked.status;
    await tx.attendanceSession.update({
      where: { id: locked.id },
      data: { status: "CANCELLED", cancellation_reason: cleanReason },
    });
    await recordAuditLog({
      actorId: opts.actor.id,
      action: AuditAction.UPDATE,
      entityType: "AttendanceSession",
      entityId: locked.id,
      beforeState: { status: prevStatus },
      afterState: { status: "CANCELLED" },
      reason: cleanReason,
      request: opts.request,
      tx,
    });
    return locked.id;
  });
}
