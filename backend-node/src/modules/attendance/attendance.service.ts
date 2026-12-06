import type { FastifyRequest } from "fastify";
import { getUniversityToday, isValidCalendarDate } from "../../common/timezone.js";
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
import { getApplicableHoliday, isStaffOnApprovedLeave } from "../holidays/holidays.service.js";
import { hasValidSubstituteApproval } from "../substitutions/substitutions.service.js";
import { resolveEffectiveDaySchedule } from "../timetable/timetable.service.js";

async function assertNoFinalizedIaCycle(
  classSectionId: string,
  subjectId: string,
  db: typeof prisma | import("@prisma/client").Prisma.TransactionClient = prisma
) {
  const finalized = await db.internalAssessmentCycle.findFirst({
    where: {
      class_section_id: classSectionId,
      subject_id: subjectId,
      status: "FINALIZED",
    },
    select: { id: true },
  });
  if (finalized) {
    throw new ValidationError(
      "Cannot open or modify attendance because the Internal Assessment cycle for this class and subject is FINALIZED."
    );
  }
}

async function authorizeSessionMarker(opts: {
  user: AuthenticatedUser;
  timetableSessionId: string | null;
  scheduledStaffId: string;
  subjectId: string;
  classSectionId: string;
  departmentId: string;
  universityId: string;
  academicDate: string;
}) {
  const roles = getUserRoles(opts.user);

  if (roles.has(RoleChoices.SUPER_ADMIN) || roles.has(RoleChoices.UNIVERSITY_ADMIN)) {
    const univIds = getScopedUniversityIds(opts.user);
    if (univIds !== null && !univIds.has(opts.universityId)) {
      throw new PermissionDeniedError("Cannot manage attendance for another university.");
    }
    const sp = await prisma.staffProfile.findFirst({
      where: { user_id: opts.user.id, is_deleted: false },
    });
    return { staffProfile: sp, subApproval: null };
  }

  if (roles.has(RoleChoices.DEPARTMENT_ADMIN)) {
    const deptIds = getScopedDepartmentIds(opts.user);
    if (deptIds === null || deptIds.has(opts.departmentId)) {
      const sp = await prisma.staffProfile.findFirst({
        where: { user_id: opts.user.id, is_deleted: false },
      });
      return { staffProfile: sp, subApproval: null };
    }
  }

  const staffProfile = await prisma.staffProfile.findFirst({
    where: { user_id: opts.user.id, is_active: true, is_deleted: false },
  });
  if (!staffProfile) {
    throw new PermissionDeniedError("No active staff profile found for your account.");
  }

  if (await isStaffOnApprovedLeave({ staffProfileId: staffProfile.id, targetDate: opts.academicDate })) {
    throw new PermissionDeniedError(
      `You are on approved leave on ${opts.academicDate} and cannot mark attendance.`
    );
  }

  const directMatch = opts.scheduledStaffId === staffProfile.id;

  if (directMatch) {
    return { staffProfile, subApproval: null };
  }

  // Only scheduled teacher or approved substitute can open/mark scheduled timetable periods
  if (!opts.timetableSessionId) {
    const assignedMatch = Boolean(
      await prisma.staffSubjectAssignment.findFirst({
        where: {
          staff_id: staffProfile.id,
          class_section_id: opts.classSectionId,
          subject_id: opts.subjectId,
          is_active: true,
          is_deleted: false,
        },
      })
    );
    if (assignedMatch) {
      return { staffProfile, subApproval: null };
    }
  }

  if (opts.timetableSessionId) {
    const approval = await hasValidSubstituteApproval({
      staffProfileId: staffProfile.id,
      timetableSessionId: opts.timetableSessionId,
      academicDate: opts.academicDate,
    });
    if (approval) {
      return { staffProfile, subApproval: approval };
    }
  }

  throw new PermissionDeniedError(
    "You are not assigned to this class and subject, nor do you have an approved substitute assignment for this session."
  );
}

function validateSessionDateBounds(opts: {
  targetDate: string;
  universityTimezone: string;
  semesterStart: string;
  semesterEnd: string;
}) {
  if (!isValidCalendarDate(opts.targetDate)) {
    throw new ValidationError({ academic_date: `Invalid calendar date '${opts.targetDate}'.` });
  }
  const univToday = getUniversityToday(opts.universityTimezone);
  if (opts.targetDate > univToday) {
    throw new ValidationError({
      academic_date: `Cannot mark attendance for a future date (${opts.targetDate}).`,
    });
  }
  if (opts.targetDate < opts.semesterStart || opts.targetDate > opts.semesterEnd) {
    throw new ValidationError({
      academic_date: `Date ${opts.targetDate} falls outside the semester window (${opts.semesterStart} to ${opts.semesterEnd}).`,
    });
  }
  return univToday;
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
            include: { semester: true, course: { include: { department: { include: { university: true } } } } },
          },
        },
      },
    },
  });
  if (!tt) throw new ValidationError("Timetable session not found.");
  if (tt.is_break || !tt.subject_id || !tt.staff_id) {
    throw new ValidationError("Cannot mark attendance for a break period.");
  }

  const cls = tt.timetable_version.class_section;
  if (cls.is_deleted || !cls.is_active) {
    throw new ValidationError("Class section is inactive or deleted.");
  }

  const targetDate = opts.academicDate || getUniversityToday(cls.course.department.university.timezone);
  const univToday = validateSessionDateBounds({
    targetDate,
    universityTimezone: cls.course.department.university.timezone,
    semesterStart: cls.semester.start_date,
    semesterEnd: cls.semester.end_date,
  });

  const tv = tt.timetable_version;
  if (tv.status !== "PUBLISHED" && tv.status !== "ARCHIVED") {
    throw new ValidationError("Attendance can only be opened for a PUBLISHED (or active historical) timetable session.");
  }
  if (
    (tv.effective_from && targetDate < tv.effective_from) ||
    (tv.effective_to && targetDate >= tv.effective_to)
  ) {
    throw new ValidationError(
      `Timetable version ${tv.version_number} is not effective on ${targetDate}.`
    );
  }
  if (tv.status === "ARCHIVED" && !tv.effective_to && targetDate >= univToday) {
    throw new ValidationError("Cannot open today's attendance against an ARCHIVED timetable version.");
  }

  const schedule = await resolveEffectiveDaySchedule({
    targetDate,
    classSectionId: cls.id,
    universityId: cls.course.department.university_id,
    departmentId: cls.course.department_id,
  });
  if (!schedule.allowed) {
    throw new ValidationError(schedule.reason || `No classes are scheduled on ${targetDate}.`);
  }
  if (schedule.customVersionId) {
    if (tv.id !== schedule.customVersionId) {
      throw new ValidationError(
        `Date ${targetDate} uses a custom Saturday timetable version. Please select a session from that custom version.`
      );
    }
  } else {
    if (tv.is_saturday_custom) {
      throw new ValidationError(
        "Custom Saturday timetable sessions can only be opened on a Saturday configured with CUSTOM_VERSION."
      );
    }
    if (schedule.effectiveWeekday !== null && tt.day_of_week !== schedule.effectiveWeekday) {
      throw new ValidationError(
        `Session weekday does not match the effective timetable day for ${targetDate}.`
      );
    }
  }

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

  await assertNoFinalizedIaCycle(cls.id, tt.subject_id);

  await authorizeSessionMarker({
    user: opts.user,
    timetableSessionId: tt.id,
    scheduledStaffId: tt.staff_id,
    subjectId: tt.subject_id,
    classSectionId: cls.id,
    departmentId: cls.course.department_id,
    universityId: cls.course.department.university_id,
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
      where: { class_section_id: cls.id, status: "ACTIVE", is_deleted: false, student: { is_deleted: false } },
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

export async function openExtraAttendanceSession(opts: {
  classSectionId: string;
  subjectId: string;
  periodNumber: number;
  startTime: string;
  endTime: string;
  user: AuthenticatedUser;
  academicDate?: string;
}) {
  if (opts.endTime <= opts.startTime) {
    throw new ValidationError({ end_time: "End time must be after start time." });
  }

  const [cls, subject] = await Promise.all([
    prisma.classSection.findFirst({
      where: { id: opts.classSectionId, is_deleted: false, is_active: true },
      include: { semester: true, course: { include: { department: { include: { university: true } } } } },
    }),
    prisma.subject.findFirst({
      where: { id: opts.subjectId, is_deleted: false, is_active: true },
    }),
  ]);
  if (!cls) throw new ValidationError("Active class section not found.");
  if (!subject) throw new ValidationError("Active subject not found.");
  if (subject.course_id !== cls.course_id || subject.semester_id !== cls.semester_id) {
    throw new ValidationError("Subject does not belong to the selected class section's course and semester.");
  }

  const targetDate = opts.academicDate || getUniversityToday(cls.course.department.university.timezone);
  validateSessionDateBounds({
    targetDate,
    universityTimezone: cls.course.department.university.timezone,
    semesterStart: cls.semester.start_date,
    semesterEnd: cls.semester.end_date,
  });

  const holiday = await getApplicableHoliday({
    universityId: cls.course.department.university_id,
    departmentId: cls.course.department_id,
    classSectionId: cls.id,
    targetDate,
    sessionStartTime: opts.startTime,
  });
  if (holiday) {
    throw new ValidationError(
      `Cannot open extra session on ${targetDate}: declared holiday '${holiday.title}' (${holiday.holiday_type}).`
    );
  }

  await assertNoFinalizedIaCycle(cls.id, subject.id);

  const assignment = await prisma.staffSubjectAssignment.findFirst({
    where: { class_section_id: cls.id, subject_id: subject.id, is_active: true, is_deleted: false },
    orderBy: [{ is_primary: "desc" }, { created_at: "asc" }],
  });
  const actorStaff = await prisma.staffProfile.findFirst({
    where: { user_id: opts.user.id, is_deleted: false },
  });
  const scheduledStaffId = assignment?.staff_id ?? actorStaff?.id ?? null;
  if (!scheduledStaffId) {
    throw new ValidationError(
      "No active staff assignment found for this class and subject to open an extra class."
    );
  }

  await authorizeSessionMarker({
    user: opts.user,
    timetableSessionId: null,
    scheduledStaffId,
    subjectId: subject.id,
    classSectionId: cls.id,
    departmentId: cls.course.department_id,
    universityId: cls.course.department.university_id,
    academicDate: targetDate,
  });

  const tv = await prisma.timetableVersion.findFirst({
    where: {
      class_section_id: cls.id,
      status: { in: ["PUBLISHED", "ARCHIVED"] },
      is_saturday_custom: false,
      effective_from: { lte: targetDate },
      OR: [{ effective_to: null }, { effective_to: { gt: targetDate } }],
    },
    orderBy: [{ status: "desc" }, { version_number: "desc" }],
  });
  const fallbackTv =
    tv ??
    (await prisma.timetableVersion.findFirst({
      where: { class_section_id: cls.id, status: "PUBLISHED" },
      orderBy: { version_number: "desc" },
    }));
  if (!fallbackTv) {
    throw new ValidationError("Class section must have a PUBLISHED timetable version before opening extra sessions.");
  }

  return prisma.$transaction(async (tx) => {
    const existing = await tx.attendanceSession.findFirst({
      where: {
        class_section_id: cls.id,
        academic_date: targetDate,
        period_number: opts.periodNumber,
        status: { not: "CANCELLED" },
      },
    });
    if (existing) {
      if (existing.status === "SUBMITTED" || existing.status === "LOCKED") {
        throw new ValidationError("Attendance for this class, date, and period has already been submitted.");
      }
      if (existing.subject_id !== subject.id) {
        throw new ValidationError(
          `Period ${opts.periodNumber} on ${targetDate} already has a session for another subject.`
        );
      }
      return existing.id;
    }

    const session = await tx.attendanceSession.create({
      data: {
        timetable_session_id: null,
        timetable_version_id: fallbackTv.id,
        class_section_id: cls.id,
        subject_id: subject.id,
        scheduled_staff_id: scheduledStaffId,
        academic_date: targetDate,
        period_number: opts.periodNumber,
        start_time: opts.startTime,
        end_time: opts.endTime,
        status: "PENDING",
      },
    });

    const enrollments = await tx.studentEnrollment.findMany({
      where: { class_section_id: cls.id, status: "ACTIVE", is_deleted: false, student: { is_deleted: false } },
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
        class_section: {
          include: { course: { include: { department: true } } },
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

    const cls = locked.class_section;
    const holiday = await getApplicableHoliday({
      universityId: cls.course.department.university_id,
      departmentId: cls.course.department_id,
      classSectionId: cls.id,
      targetDate: locked.academic_date,
      sessionStartTime: locked.start_time,
    });
    if (holiday) {
      throw new ValidationError(
        `Cannot submit attendance on ${locked.academic_date}: declared holiday '${holiday.title}' (${holiday.holiday_type}).`
      );
    }

    await assertNoFinalizedIaCycle(cls.id, locked.subject_id, tx);

    const { staffProfile, subApproval } = await authorizeSessionMarker({
      user: opts.user,
      timetableSessionId: locked.timetable_session_id,
      scheduledStaffId: locked.scheduled_staff_id,
      subjectId: locked.subject_id,
      classSectionId: cls.id,
      departmentId: cls.course.department_id,
      universityId: cls.course.department.university_id,
      academicDate: locked.academic_date,
    });

    const recordMap = new Map(locked.records.map((r) => [r.student_enrollment_id, r]));
    const seen = new Set<string>();
    const groupedUpdates = new Map<string, { status: string; remarks: string; ids: string[] }>();

    for (const item of opts.records) {
      if (item.status === "PENDING") {
        throw new ValidationError("Submitted attendance records cannot have status PENDING.");
      }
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
      universityId: cls.course.department.university_id,
      action: AuditAction.CREATE,
      entityType: "AttendanceSession",
      entityId: locked.id,
      afterState: {
        status: nextStatus,
        academic_date: locked.academic_date,
        period_number: locked.period_number,
        records_submitted: opts.records.length,
        via_substitute: Boolean(subApproval),
        is_extra_session: !locked.timetable_session_id,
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
  if (!opts.corrections.length) {
    throw new ValidationError({ corrections: "At least one correction record is required." });
  }

  return prisma.$transaction(async (tx) => {
    const locked = await tx.attendanceSession.findUnique({
      where: { id: opts.sessionId },
      include: {
        class_section: { include: { course: { include: { department: true } } } },
        records: true,
      },
    });
    if (!locked) throw new ValidationError("Attendance session not found.");
    if (locked.status !== "SUBMITTED" && locked.status !== "LOCKED") {
      throw new ValidationError("Only SUBMITTED or LOCKED attendance sessions can be corrected.");
    }

    await assertNoFinalizedIaCycle(locked.class_section_id, locked.subject_id, tx);

    const recordsMap = new Map(locked.records.map((r) => [r.student_enrollment_id, r]));
    const seen = new Set<string>();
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
      if (item.status === "PENDING") {
        throw new ValidationError("Correction target status cannot be PENDING.");
      }
      if (seen.has(item.student_enrollment)) {
        throw new ValidationError("Duplicate student_enrollment in attendance corrections.");
      }
      seen.add(item.student_enrollment);
      const rec = recordsMap.get(item.student_enrollment);
      if (!rec) {
        throw new ValidationError(
          `Student enrollment ${item.student_enrollment} not found in session.`
        );
      }
      if (rec.status === item.status && (item.remarks === undefined || item.remarks === rec.remarks)) {
        continue;
      }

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
      universityId: locked.class_section.course.department.university_id,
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
    const locked = await tx.attendanceSession.findUnique({
      where: { id: opts.sessionId },
      include: { class_section: { include: { course: { include: { department: true } } } } },
    });
    if (!locked) throw new ValidationError("Attendance session not found.");
    if (locked.status === "CANCELLED") {
      throw new ValidationError("Session is already cancelled.");
    }
    await assertNoFinalizedIaCycle(locked.class_section_id, locked.subject_id, tx);

    const prevStatus = locked.status;
    await tx.attendanceSession.update({
      where: { id: locked.id },
      data: { status: "CANCELLED", cancellation_reason: cleanReason },
    });
    await recordAuditLog({
      actorId: opts.actor.id,
      universityId: locked.class_section.course.department.university_id,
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

export async function scanStudentQrAttendance(opts: {
  sessionId: string;
  qrCode: string;
  status?: "PRESENT" | "OD";
  user: AuthenticatedUser;
}) {
  const raw = opts.qrCode.trim();
  if (!raw) {
    throw new ValidationError({ qr_code: "QR code value cannot be empty." });
  }
  const token = raw.startsWith("PUCS:STU:") ? raw.slice("PUCS:STU:".length).trim() : raw;
  const targetStatus = opts.status || "PRESENT";

  return prisma.$transaction(async (tx) => {
    const session = await tx.attendanceSession.findUnique({
      where: { id: opts.sessionId },
      include: {
        class_section: { include: { course: { include: { department: true } } } },
        records: true,
      },
    });
    if (!session) throw new ValidationError("Attendance session not found.");
    if (session.status !== "PENDING") {
      throw new ValidationError(
        `Cannot scan QR into session with status '${session.status}'. Session must be PENDING.`
      );
    }

    const cls = session.class_section;
    const holiday = await getApplicableHoliday({
      universityId: cls.course.department.university_id,
      departmentId: cls.course.department_id,
      classSectionId: cls.id,
      targetDate: session.academic_date,
      sessionStartTime: session.start_time,
    });
    if (holiday) {
      throw new ValidationError(
        `Cannot mark attendance on ${session.academic_date}: declared holiday '${holiday.title}'.`
      );
    }

    await assertNoFinalizedIaCycle(cls.id, session.subject_id, tx);

    await authorizeSessionMarker({
      user: opts.user,
      timetableSessionId: session.timetable_session_id,
      scheduledStaffId: session.scheduled_staff_id,
      subjectId: session.subject_id,
      classSectionId: cls.id,
      departmentId: cls.course.department_id,
      universityId: cls.course.department.university_id,
      academicDate: session.academic_date,
    });

    const student = await tx.student.findFirst({
      where: { qr_token: token, is_deleted: false },
      include: {
        enrollments: {
          where: { is_deleted: false, status: "ACTIVE" },
          include: { class_section: { include: { course: { select: { code: true } } } } },
        },
      },
    });
    if (!student) {
      throw new ValidationError({
        qr_code: "Invalid or unrecognized student QR code.",
      });
    }

    const matchingEnrollment = student.enrollments.find((e) => e.class_section_id === cls.id);
    if (!matchingEnrollment) {
      const otherCls = student.enrollments[0]?.class_section;
      const clsLabel = otherCls ? `${otherCls.course.code} ${otherCls.name}` : "another class";
      throw new ValidationError({
        qr_code: `QR belongs to ${student.full_name} (${student.registration_number}), who is enrolled in ${clsLabel} rather than ${cls.course.code} ${cls.name}.`,
      });
    }

    const now = new Date();
    const existingRec = session.records.find(
      (r) => r.student_enrollment_id === matchingEnrollment.id
    );
    const alreadyMarked = Boolean(existingRec && existingRec.status === targetStatus);

    if (existingRec) {
      await tx.studentAttendance.update({
        where: { id: existingRec.id },
        data: {
          status: targetStatus,
          remarks: existingRec.remarks || "Marked via QR scan",
          marked_by_id: opts.user.id,
          marked_at: now,
        },
      });
    } else {
      await tx.studentAttendance.create({
        data: {
          attendance_session_id: session.id,
          student_enrollment_id: matchingEnrollment.id,
          status: targetStatus,
          remarks: "Marked via QR scan",
          marked_by_id: opts.user.id,
          marked_at: now,
        },
      });
    }

    const updatedRecords = await tx.studentAttendance.findMany({
      where: { attendance_session_id: session.id },
      select: { status: true },
    });
    const presentCount = updatedRecords.filter((r) => r.status === "PRESENT" || r.status === "OD").length;

    return {
      sessionId: session.id,
      already_marked: alreadyMarked,
      scanned_student: {
        student_enrollment: matchingEnrollment.id,
        registration_number: student.registration_number,
        full_name: student.full_name,
        roll_number: matchingEnrollment.roll_number,
        status: targetStatus,
      },
      present_count: presentCount,
      total_count: updatedRecords.length,
    };
  });
}
