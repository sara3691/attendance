import type { FastifyRequest } from "fastify";
import { buildTimezoneEndOfDay, getUniversityToday, isValidCalendarDate } from "../../common/timezone.js";
import { ValidationError } from "../../common/errors.js";
import { prisma } from "../../db/prisma.js";
import { AuditAction, recordAuditLog } from "../audit/audit.service.js";
import { getApplicableHoliday, isStaffOnApprovedLeave } from "../holidays/holidays.service.js";
import { NotificationCategory, notifyUser } from "../notifications/notifications.service.js";
import { resolveEffectiveDaySchedule } from "../timetable/timetable.service.js";

export async function validateSubstituteEligibility(opts: {
  proposedSubstituteId: string;
  requestingStaffId: string;
  requestingUniversityId: string;
  timetableSession: {
    id: string;
    day_of_week: number;
    start_time: string;
    end_time: string;
    timetable_version_id: string;
    timetable_version: {
      status: string;
      is_saturday_custom: boolean;
      class_section_id: string;
      class_section: {
        semester_id: string;
        semester: { start_date: string; end_date: string };
        course: { department_id: string; department: { university_id: string } };
      };
    };
  };
  academicDate: string;
  excludeSubRequestId?: string;
}) {
  if (!isValidCalendarDate(opts.academicDate)) {
    throw new ValidationError({ academic_date: "Invalid calendar date." });
  }
  if (opts.academicDate < getUniversityToday()) {
    throw new ValidationError({ academic_date: "Substitute requests cannot be created for past dates." });
  }
  if (opts.requestingStaffId === opts.proposedSubstituteId) {
    throw new ValidationError({ proposed_substitute: "Proposed substitute must be a different staff member." });
  }

  const subStaff = await prisma.staffProfile.findFirst({
    where: { id: opts.proposedSubstituteId, is_deleted: false, is_active: true },
    include: { user: { select: { full_name: true } } },
  });
  if (!subStaff || subStaff.university_id !== opts.requestingUniversityId) {
    throw new ValidationError({
      proposed_substitute: "Proposed substitute must be an active colleague in the same university.",
    });
  }

  const cls = opts.timetableSession.timetable_version.class_section;
  const holiday = await getApplicableHoliday({
    universityId: cls.course.department.university_id,
    departmentId: cls.course.department_id,
    classSectionId: opts.timetableSession.timetable_version.class_section_id,
    targetDate: opts.academicDate,
    sessionStartTime: opts.timetableSession.start_time,
  });
  if (holiday) {
    throw new ValidationError({
      academic_date: `Cannot request substitute on ${opts.academicDate}: declared holiday '${holiday.title}'.`,
    });
  }

  const eff = await resolveEffectiveDaySchedule({
    targetDate: opts.academicDate,
    classSectionId: opts.timetableSession.timetable_version.class_section_id,
    universityId: cls.course.department.university_id,
    departmentId: cls.course.department_id,
  });
  if (!eff.allowed || eff.effectiveWeekday === null) {
    throw new ValidationError({
      academic_date: eff.reason || "No classes scheduled on this date.",
    });
  }
  if (
    eff.customVersionId
      ? opts.timetableSession.timetable_version_id !== eff.customVersionId
      : opts.timetableSession.day_of_week !== eff.effectiveWeekday
  ) {
    throw new ValidationError({
      academic_date: `Selected timetable slot is scheduled for weekday ${opts.timetableSession.day_of_week}, which does not match ${opts.academicDate}.`,
    });
  }

  if (await isStaffOnApprovedLeave({ staffProfileId: subStaff.id, targetDate: opts.academicDate })) {
    throw new ValidationError({
      proposed_substitute: `${subStaff.user.full_name} has approved leave on ${opts.academicDate}.`,
    });
  }

  // Ensure proposed substitute is not already teaching an overlapping class at that effective weekday/time
  const ownConflict = await prisma.timetableSession.findFirst({
    where: {
      staff_id: subStaff.id,
      day_of_week: eff.effectiveWeekday,
      is_break: false,
      start_time: { lt: opts.timetableSession.end_time },
      end_time: { gt: opts.timetableSession.start_time },
      timetable_version: {
        status: "PUBLISHED",
        is_saturday_custom: opts.timetableSession.timetable_version.is_saturday_custom,
        class_section: { semester_id: cls.semester_id },
      },
    },
    include: {
      timetable_version: { include: { class_section: { include: { course: { select: { code: true } } } } } },
    },
  });
  if (ownConflict) {
    const clashCls = ownConflict.timetable_version.class_section;
    throw new ValidationError({
      proposed_substitute: `Schedule clash: ${subStaff.user.full_name} is already teaching ${clashCls.course.code} ${clashCls.name} (${ownConflict.start_time}-${ownConflict.end_time}).`,
    });
  }

  // Ensure substitute isn't already covering another overlapping substitute slot that date
  const otherSubs = await prisma.substituteRequest.findMany({
    where: {
      proposed_substitute_id: subStaff.id,
      academic_date: opts.academicDate,
      status: { in: ["PENDING", "APPROVED"] },
      ...(opts.excludeSubRequestId ? { id: { not: opts.excludeSubRequestId } } : {}),
    },
    include: { timetable_session: true },
  });
  const subTimeClash = otherSubs.find(
    (s) =>
      s.timetable_session.start_time < opts.timetableSession.end_time &&
      s.timetable_session.end_time > opts.timetableSession.start_time
  );
  if (subTimeClash) {
    throw new ValidationError({
      proposed_substitute: `${subStaff.user.full_name} already has a substitute assignment at an overlapping time on ${opts.academicDate}.`,
    });
  }

  return subStaff;
}

export async function reviewSubstituteRequest(opts: {
  subRequestId: string;
  decision: "APPROVED" | "REJECTED";
  reviewerId: string;
  remarks?: string;
  request?: FastifyRequest;
}) {
  const locked = await prisma.substituteRequest.findUnique({
    where: { id: opts.subRequestId },
    include: {
      requesting_staff: true,
      proposed_substitute: true,
      timetable_session: {
        include: {
          subject: true,
          timetable_version: {
            include: {
              class_section: {
                include: {
                  semester: true,
                  course: { include: { department: true } },
                },
              },
            },
          },
        },
      },
    },
  });
  if (!locked) throw new ValidationError("Substitute request not found.");
  if (locked.status !== "PENDING") {
    throw new ValidationError("Only PENDING substitute requests can be reviewed.");
  }

  if (opts.decision === "APPROVED") {
    await validateSubstituteEligibility({
      proposedSubstituteId: locked.proposed_substitute_id,
      requestingStaffId: locked.requesting_staff_id,
      requestingUniversityId: locked.requesting_staff.university_id,
      timetableSession: locked.timetable_session,
      academicDate: locked.academic_date,
      excludeSubRequestId: locked.id,
    });
  }

  const univTz = locked.timetable_session.timetable_version.class_section.course.department;
  const univ = await prisma.university.findUnique({
    where: { id: univTz.university_id },
    select: { timezone: true },
  });

  return prisma.$transaction(async (tx) => {
    const fresh = await tx.substituteRequest.findUnique({ where: { id: locked.id } });
    if (!fresh || fresh.status !== "PENDING") {
      throw new ValidationError("Only PENDING substitute requests can be reviewed.");
    }

    await tx.substituteRequest.update({
      where: { id: locked.id },
      data: { status: opts.decision },
    });

    if (opts.decision === "APPROVED") {
      const expiresAt = buildTimezoneEndOfDay(locked.academic_date, univ?.timezone);
      await tx.substituteApproval.create({
        data: {
          substitute_request_id: locked.id,
          approved_substitute_id: locked.proposed_substitute_id,
          approved_by_id: opts.reviewerId,
          timetable_session_id: locked.timetable_session_id,
          valid_date: locked.academic_date,
          period_number: locked.timetable_session.period_number,
          expires_at: expiresAt,
        },
      });
    }

    await recordAuditLog({
      actorId: opts.reviewerId,
      universityId: locked.requesting_staff.university_id,
      action: opts.decision === "APPROVED" ? AuditAction.APPROVE : AuditAction.REJECT,
      entityType: "SubstituteRequest",
      entityId: locked.id,
      afterState: {
        status: opts.decision,
        timetable_session_id: locked.timetable_session_id,
        academic_date: locked.academic_date,
        substitute_id: locked.proposed_substitute_id,
      },
      reason: opts.remarks ?? "",
      request: opts.request,
      tx,
    });

    await notifyUser({
      recipientId: locked.requesting_staff.user_id,
      title: `Substitute Request ${opts.decision}`,
      message: `Substitute request for ${locked.academic_date} P${locked.timetable_session.period_number} was ${opts.decision.toLowerCase()}.`,
      category: NotificationCategory.SUBSTITUTE,
      link: "/leaves",
      tx,
    });

    if (opts.decision === "APPROVED") {
      await notifyUser({
        recipientId: locked.proposed_substitute.user_id,
        title: "Substitute Session Assigned",
        message: `You are approved as substitute on ${locked.academic_date} P${locked.timetable_session.period_number}.`,
        category: NotificationCategory.SUBSTITUTE,
        link: "/attendance",
        tx,
      });
    }

    return tx.substituteRequest.findUniqueOrThrow({
      where: { id: locked.id },
      include: {
        requesting_staff: { include: { user: { select: { full_name: true } } } },
        proposed_substitute: { include: { user: { select: { full_name: true } } } },
        timetable_session: {
          include: {
            subject: { select: { code: true } },
            timetable_version: {
              include: { class_section: { include: { course: { select: { code: true } } } } },
            },
          },
        },
        approval: {
          include: {
            approved_substitute: { include: { user: { select: { full_name: true } } } },
          },
        },
      },
    });
  });
}

export async function hasValidSubstituteApproval(opts: {
  staffProfileId: string;
  timetableSessionId: string;
  academicDate: string;
}) {
  return prisma.substituteApproval.findFirst({
    where: {
      approved_substitute_id: opts.staffProfileId,
      timetable_session_id: opts.timetableSessionId,
      valid_date: opts.academicDate,
      is_used: false,
      expires_at: { gte: new Date() },
      substitute_request: { status: "APPROVED" },
    },
  });
}
