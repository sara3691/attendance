import type { FastifyRequest } from "fastify";
import { getUniversityToday } from "../../common/timezone.js";
import { ValidationError } from "../../common/errors.js";
import { prisma } from "../../db/prisma.js";
import { AuditAction, recordAuditLog } from "../audit/audit.service.js";

export async function validateTimetableSessionConflicts(opts: {
  versionId: string;
  dayOfWeek: number;
  periodNumber: number;
  startTime: string;
  endTime: string;
  subjectId?: string | null;
  staffId?: string | null;
  roomCode?: string;
  isBreak: boolean;
  excludeSessionId?: string;
}) {
  if (opts.endTime <= opts.startTime) {
    throw new ValidationError({ end_time: "End time must be after start time." });
  }
  if (opts.isBreak) return;

  if (!opts.subjectId || !opts.staffId) {
    throw new ValidationError("Non-break timetable sessions require both subject and staff.");
  }

  const version = await prisma.timetableVersion.findUnique({
    where: { id: opts.versionId },
    include: { class_section: { include: { course: true, semester: true } } },
  });
  if (!version) throw new ValidationError("Timetable version not found.");

  const [subject, staff, assignment] = await Promise.all([
    prisma.subject.findFirst({ where: { id: opts.subjectId, is_deleted: false } }),
    prisma.staffProfile.findFirst({
      where: { id: opts.staffId, is_deleted: false },
      include: { user: true },
    }),
    prisma.staffSubjectAssignment.findFirst({
      where: {
        staff_id: opts.staffId,
        class_section_id: version.class_section_id,
        subject_id: opts.subjectId,
        is_active: true,
        is_deleted: false,
      },
    }),
  ]);

  if (!subject) throw new ValidationError({ subject: "Subject not found." });
  if (!staff) throw new ValidationError({ staff: "Staff not found." });

  if (
    subject.course_id !== version.class_section.course_id ||
    subject.semester_id !== version.class_section.semester_id
  ) {
    throw new ValidationError({
      subject: "Subject does not belong to this class section's course and semester.",
    });
  }
  if (!assignment) {
    throw new ValidationError({
      staff: `Staff ${staff.employee_code} is not assigned to teach ${subject.code} for this class.`,
    });
  }

  // 1. Staff conflicts in PUBLISHED timetables (other classes in same semester)
  const publishedStaffConflict = await prisma.timetableSession.findFirst({
    where: {
      day_of_week: opts.dayOfWeek,
      staff_id: staff.id,
      is_break: false,
      start_time: { lt: opts.endTime },
      end_time: { gt: opts.startTime },
      timetable_version: {
        status: "PUBLISHED",
        is_saturday_custom: version.is_saturday_custom,
        class_section_id: { not: version.class_section_id },
        class_section: { semester_id: version.class_section.semester_id },
      },
    },
    include: {
      timetable_version: {
        include: { class_section: { include: { course: true, semester: true } } },
      },
    },
  });
  if (publishedStaffConflict) {
    const cs = publishedStaffConflict.timetable_version.class_section;
    throw new ValidationError({
      staff: `Staff conflict: ${staff.user.full_name} is already scheduled in ${cs.course.code} - ${cs.name} (${cs.semester.name}) on day ${opts.dayOfWeek} (${publishedStaffConflict.start_time}-${publishedStaffConflict.end_time}).`,
    });
  }

  // Staff conflict within same draft
  const draftStaffConflict = await prisma.timetableSession.findFirst({
    where: {
      timetable_version_id: version.id,
      day_of_week: opts.dayOfWeek,
      staff_id: staff.id,
      is_break: false,
      start_time: { lt: opts.endTime },
      end_time: { gt: opts.startTime },
      ...(opts.excludeSessionId ? { id: { not: opts.excludeSessionId } } : {}),
    },
  });
  if (draftStaffConflict) {
    throw new ValidationError({
      staff: "Staff member already has an overlapping session in this timetable draft.",
    });
  }

  // 2. Room conflicts in PUBLISHED timetables
  const cleanRoom = (opts.roomCode || "").trim().toUpperCase();
  if (cleanRoom) {
    const roomConflicts = await prisma.timetableSession.findMany({
      where: {
        day_of_week: opts.dayOfWeek,
        is_break: false,
        start_time: { lt: opts.endTime },
        end_time: { gt: opts.startTime },
        timetable_version: {
          status: "PUBLISHED",
          is_saturday_custom: version.is_saturday_custom,
          class_section_id: { not: version.class_section_id },
          class_section: { semester_id: version.class_section.semester_id },
        },
      },
      include: {
        timetable_version: {
          include: { class_section: { include: { course: true, semester: true } } },
        },
      },
    });
    const matched = roomConflicts.find(
      (rc) => rc.room_code.trim().toUpperCase() === cleanRoom
    );
    if (matched) {
      const cs = matched.timetable_version.class_section;
      throw new ValidationError({
        room_code: `Classroom conflict: Room ${cleanRoom} is already booked by ${cs.course.code} - ${cs.name} (${cs.semester.name}) on day ${opts.dayOfWeek} (${matched.start_time}-${matched.end_time}).`,
      });
    }
  }
}

export async function publishTimetableVersion(opts: {
  versionId: string;
  actorId: string;
  effectiveFrom?: string;
  request?: FastifyRequest;
}) {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.timetableVersion.findUnique({
      where: { id: opts.versionId },
      include: { sessions: true },
    });
    if (!locked) throw new ValidationError("Timetable version not found.");
    if (locked.status !== "DRAFT") {
      throw new ValidationError("Only DRAFT timetable versions can be published.");
    }
    if (!locked.sessions.length) {
      throw new ValidationError("Cannot publish an empty timetable version.");
    }

    for (const s of locked.sessions) {
      await validateTimetableSessionConflicts({
        versionId: locked.id,
        dayOfWeek: s.day_of_week,
        periodNumber: s.period_number,
        startTime: s.start_time,
        endTime: s.end_time,
        subjectId: s.subject_id,
        staffId: s.staff_id,
        roomCode: s.room_code,
        isBreak: s.is_break,
        excludeSessionId: s.id,
      });
    }

    const effDate = opts.effectiveFrom || getUniversityToday();

    await tx.timetableVersion.updateMany({
      where: {
        class_section_id: locked.class_section_id,
        is_saturday_custom: locked.is_saturday_custom,
        status: "PUBLISHED",
      },
      data: { status: "ARCHIVED", effective_to: effDate },
    });

    const published = await tx.timetableVersion.update({
      where: { id: locked.id },
      data: {
        status: "PUBLISHED",
        effective_from: effDate,
        published_by_id: opts.actorId,
        published_at: new Date(),
      },
    });

    await recordAuditLog({
      actorId: opts.actorId,
      action: AuditAction.UPDATE,
      entityType: "TimetableVersion",
      entityId: published.id,
      afterState: {
        status: "PUBLISHED",
        class_section_id: published.class_section_id,
        version_number: published.version_number,
      },
      request: opts.request,
      tx,
    });

    return published;
  });
}
