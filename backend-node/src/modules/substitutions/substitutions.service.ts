import type { FastifyRequest } from "fastify";
import { buildTimezoneEndOfDay } from "../../common/timezone.js";
import { ValidationError } from "../../common/errors.js";
import { prisma } from "../../db/prisma.js";
import { AuditAction, recordAuditLog } from "../audit/audit.service.js";
import { NotificationCategory, notifyUser } from "../notifications/notifications.service.js";

export async function reviewSubstituteRequest(opts: {
  subRequestId: string;
  decision: "APPROVED" | "REJECTED";
  reviewerId: string;
  remarks?: string;
  request?: FastifyRequest;
}) {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.substituteRequest.findUnique({
      where: { id: opts.subRequestId },
      include: {
        requesting_staff: true,
        proposed_substitute: true,
        timetable_session: { include: { subject: true } },
      },
    });
    if (!locked) throw new ValidationError("Substitute request not found.");
    if (locked.status !== "PENDING") {
      throw new ValidationError("Only PENDING substitute requests can be reviewed.");
    }

    await tx.substituteRequest.update({
      where: { id: locked.id },
      data: { status: opts.decision },
    });

    if (opts.decision === "APPROVED") {
      const expiresAt = buildTimezoneEndOfDay(locked.academic_date);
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
