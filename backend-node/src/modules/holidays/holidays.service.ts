import type { Holiday } from "@prisma/client";
import type { FastifyRequest } from "fastify";
import { ValidationError } from "../../common/errors.js";
import { prisma } from "../../db/prisma.js";
import { AuditAction, recordAuditLog } from "../audit/audit.service.js";
import { NotificationCategory, notifyUser } from "../notifications/notifications.service.js";

export function selectBlockingHoliday(
  holidays: Holiday[],
  sessionStartTime?: string | null
): Holiday | null {
  if (!holidays.length) return null;
  const ordered = [...holidays].sort((a, b) => {
    const score = (h: Holiday) => (h.class_section_id ? 2 : h.department_id ? 1 : 0);
    return score(b) - score(a);
  });
  const top = ordered[0]!;
  if (top.holiday_type === "SPECIAL_WORKING_DAY") return null;
  if (top.holiday_type === "FULL_DAY") return top;
  if (sessionStartTime) {
    const noon = "12:30:00";
    if (top.holiday_type === "HALF_DAY_MORNING" && sessionStartTime < noon) return top;
    if (top.holiday_type === "HALF_DAY_AFTERNOON" && sessionStartTime >= noon) return top;
    return null;
  }
  return top;
}

export async function preloadHolidaysByDate(opts: {
  universityId: string;
  departmentId: string;
  classSectionId: string;
  dates: string[];
}): Promise<Map<string, Holiday[]>> {
  const map = new Map<string, Holiday[]>();
  if (!opts.dates.length) return map;

  const holidays = await prisma.holiday.findMany({
    where: {
      is_deleted: false,
      university_id: opts.universityId,
      date: { in: opts.dates },
      OR: [
        { class_section_id: opts.classSectionId },
        { class_section_id: null, department_id: opts.departmentId },
        { class_section_id: null, department_id: null },
      ],
    },
  });
  for (const h of holidays) {
    const arr = map.get(h.date) ?? [];
    arr.push(h);
    map.set(h.date, arr);
  }
  return map;
}

export async function getApplicableHoliday(opts: {
  universityId: string;
  departmentId: string;
  classSectionId: string;
  targetDate: string;
  sessionStartTime?: string | null;
}): Promise<Holiday | null> {
  const map = await preloadHolidaysByDate({
    universityId: opts.universityId,
    departmentId: opts.departmentId,
    classSectionId: opts.classSectionId,
    dates: [opts.targetDate],
  });
  return selectBlockingHoliday(map.get(opts.targetDate) ?? [], opts.sessionStartTime);
}

export async function isStaffOnApprovedLeave(opts: {
  staffProfileId: string;
  targetDate: string;
}): Promise<boolean> {
  const leave = await prisma.leaveRequest.findFirst({
    where: {
      staff_id: opts.staffProfileId,
      status: "APPROVED",
      start_date: { lte: opts.targetDate },
      end_date: { gte: opts.targetDate },
    },
    select: { id: true },
  });
  return Boolean(leave);
}

/**
 * When an unexpected holiday is declared on a date where attendance sessions were already opened,
 * cancel any non-cancelled sessions whose scope/time fall under the holiday (excluding classes
 * with FINALIZED IA cycles) so that unexpected holidays are excluded from conducted totals.
 */
export async function cancelSessionsBlockedByHoliday(opts: {
  holiday: Holiday;
  actorId: string;
  request?: FastifyRequest;
  tx: import("@prisma/client").Prisma.TransactionClient;
}): Promise<number> {
  if (opts.holiday.holiday_type === "SPECIAL_WORKING_DAY") return 0;
  const h = opts.holiday;

  const candidateSessions = await opts.tx.attendanceSession.findMany({
    where: {
      academic_date: h.date,
      status: { not: "CANCELLED" },
      ...(h.class_section_id
        ? { class_section_id: h.class_section_id }
        : h.department_id
          ? { class_section: { course: { department_id: h.department_id } } }
          : { class_section: { course: { department: { university_id: h.university_id } } } }),
    },
  });

  let cancelledCount = 0;
  const noon = "12:30:00";
  for (const sess of candidateSessions) {
    if (h.holiday_type === "HALF_DAY_MORNING" && sess.start_time >= noon) continue;
    if (h.holiday_type === "HALF_DAY_AFTERNOON" && sess.start_time < noon) continue;

    const finalized = await opts.tx.internalAssessmentCycle.findFirst({
      where: {
        class_section_id: sess.class_section_id,
        subject_id: sess.subject_id,
        status: "FINALIZED",
      },
      select: { id: true },
    });
    if (finalized) continue;

    await opts.tx.attendanceSession.update({
      where: { id: sess.id },
      data: {
        status: "CANCELLED",
        cancellation_reason: `Declared unexpected holiday: ${h.title} (${h.holiday_type})`,
      },
    });
    await recordAuditLog({
      actorId: opts.actorId,
      universityId: h.university_id,
      action: AuditAction.UPDATE,
      entityType: "AttendanceSession",
      entityId: sess.id,
      beforeState: { status: sess.status },
      afterState: { status: "CANCELLED" },
      reason: `Declared holiday: ${h.title}`,
      request: opts.request,
      tx: opts.tx,
    });
    cancelledCount += 1;
  }
  return cancelledCount;
}

export async function reviewLeaveRequest(opts: {
  leaveId: string;
  decision: "APPROVED" | "REJECTED";
  reviewerId: string;
  remarks?: string;
  request?: FastifyRequest;
}) {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.leaveRequest.findUnique({
      where: { id: opts.leaveId },
      include: { staff: { include: { user: true } } },
    });
    if (!locked) throw new ValidationError("Leave request not found.");
    if (locked.status !== "PENDING") {
      throw new ValidationError("Only PENDING leave requests can be reviewed.");
    }

    const updated = await tx.leaveRequest.update({
      where: { id: locked.id },
      data: {
        status: opts.decision,
        reviewed_by_id: opts.reviewerId,
        reviewed_at: new Date(),
        review_remarks: opts.remarks ?? "",
      },
      include: { staff: { include: { user: true } } },
    });

    await recordAuditLog({
      actorId: opts.reviewerId,
      action: opts.decision === "APPROVED" ? AuditAction.APPROVE : AuditAction.REJECT,
      entityType: "LeaveRequest",
      entityId: updated.id,
      afterState: { status: opts.decision, remarks: opts.remarks ?? "" },
      reason: opts.remarks ?? "",
      request: opts.request,
      tx,
    });

    await notifyUser({
      recipientId: updated.staff.user_id,
      title: `Leave Request ${opts.decision}`,
      message: `Your leave request (${updated.start_date} to ${updated.end_date}) has been ${opts.decision.toLowerCase()}.`,
      category: NotificationCategory.LEAVE,
      link: "/leaves",
      tx,
    });

    return updated;
  });
}
