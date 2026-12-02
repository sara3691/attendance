import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { NotFoundError, PermissionDeniedError, ValidationError } from "../../common/errors.js";
import { buildPaginatedResponse, parsePagination } from "../../common/pagination.js";
import { prisma } from "../../db/prisma.js";
import {
  getScopedDepartmentIds,
  getScopedUniversityIds,
  getUserRoles,
  requireDepartmentAdminOrAbove,
  requireTeachingStaffOrAbove,
  RoleChoices,
} from "../accounts/permissions.js";
import { AuditAction, recordAuditLog } from "../audit/audit.service.js";
import { reviewSubstituteRequest, validateSubstituteEligibility } from "./substitutions.service.js";

const subCreateSchema = z.object({
  proposed_substitute: z.string().uuid(),
  timetable_session: z.string().uuid(),
  academic_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().min(1),
  leave_request: z.string().uuid().nullable().optional(),
});

const subReviewSchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
  remarks: z.string().optional().default(""),
});

function serializeSubRequest(sr: {
  id: string;
  requesting_staff_id: string;
  proposed_substitute_id: string;
  timetable_session_id: string;
  academic_date: string;
  reason: string;
  leave_request_id: string | null;
  status: string;
  created_at: Date;
  requesting_staff: { user: { full_name: string } };
  proposed_substitute: { user: { full_name: string } };
  timetable_session: {
    period_number: number;
    subject: { code: string } | null;
    timetable_version: { class_section: { name: string; course: { code: string } } };
  };
  approval: {
    id: string;
    approved_substitute_id: string;
    valid_date: string;
    period_number: number;
    is_used: boolean;
    expires_at: Date;
    approved_at: Date;
    approved_substitute: { user: { full_name: string } };
  } | null;
}) {
  const cls = sr.timetable_session.timetable_version.class_section;
  return {
    id: sr.id,
    requesting_staff: sr.requesting_staff_id,
    requesting_staff_name: sr.requesting_staff.user.full_name,
    proposed_substitute: sr.proposed_substitute_id,
    proposed_substitute_name: sr.proposed_substitute.user.full_name,
    timetable_session: sr.timetable_session_id,
    subject_code: sr.timetable_session.subject?.code ?? null,
    period_number: sr.timetable_session.period_number,
    class_section_label: `${cls.course.code} ${cls.name}`,
    academic_date: sr.academic_date,
    reason: sr.reason,
    leave_request: sr.leave_request_id,
    status: sr.status,
    approval: sr.approval
      ? {
          id: sr.approval.id,
          approved_substitute: sr.approval.approved_substitute_id,
          approved_substitute_name: sr.approval.approved_substitute.user.full_name,
          valid_date: sr.approval.valid_date,
          period_number: sr.approval.period_number,
          is_used: sr.approval.is_used,
          expires_at: sr.approval.expires_at.toISOString(),
          approved_at: sr.approval.approved_at.toISOString(),
        }
      : null,
    created_at: sr.created_at.toISOString(),
  };
}

const subInclude = {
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
} as const;

export async function substitutionsRoutes(app: FastifyInstance) {
  app.get("/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const roles = getUserRoles(request.user!);
    let where: Record<string, unknown> = {};

    if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
      where = {
        OR: [
          { requesting_staff: { user_id: request.user!.id } },
          { proposed_substitute: { user_id: request.user!.id } },
        ],
      };
    } else {
      const univIds = getScopedUniversityIds(request.user!);
      const deptIds = getScopedDepartmentIds(request.user!);
      if (univIds !== null) {
        where.requesting_staff = { university_id: { in: Array.from(univIds) } };
      }
      if (deptIds !== null) {
        where.timetable_session = {
          timetable_version: {
            class_section: { course: { department_id: { in: Array.from(deptIds) } } },
          },
        };
      }
    }

    const [count, rows] = await Promise.all([
      prisma.substituteRequest.count({ where }),
      prisma.substituteRequest.findMany({
        where,
        include: subInclude,
        orderBy: [{ academic_date: "desc" }, { created_at: "desc" }],
        skip,
        take,
      }),
    ]);

    return buildPaginatedResponse({
      count,
      results: rows.map(serializeSubRequest),
      page,
      pageSize,
      request,
    });
  });

  app.post("/", { preHandler: [requireTeachingStaffOrAbove] }, async (request, reply) => {
    const body = subCreateSchema.parse(request.body);
    const staffProfile = await prisma.staffProfile.findFirst({
      where: { user_id: request.user!.id, is_deleted: false },
    });
    if (!staffProfile) {
      throw new ValidationError("Authenticated user does not have an active StaffProfile.");
    }

    const session = await prisma.timetableSession.findUnique({
      where: { id: body.timetable_session },
      include: {
        timetable_version: {
          include: {
            class_section: {
              include: { semester: true, course: { include: { department: true } } },
            },
          },
        },
      },
    });
    if (!session) throw new NotFoundError("Timetable session not found.");
    if (session.timetable_version.status !== "PUBLISHED") {
      throw new ValidationError({
        timetable_session: "Substitute requests can only reference a PUBLISHED timetable session.",
      });
    }
    if (session.is_break) {
      throw new ValidationError({
        timetable_session: "Cannot request substitute for a break period.",
      });
    }
    if (session.staff_id !== staffProfile.id) {
      throw new PermissionDeniedError(
        "You can only request a substitute for your own scheduled timetable session."
      );
    }

    await validateSubstituteEligibility({
      proposedSubstituteId: body.proposed_substitute,
      requestingStaffId: staffProfile.id,
      requestingUniversityId: staffProfile.university_id,
      timetableSession: session,
      academicDate: body.academic_date,
    });

    const obj = await prisma.substituteRequest.create({
      data: {
        requesting_staff_id: staffProfile.id,
        proposed_substitute_id: body.proposed_substitute,
        timetable_session_id: session.id,
        academic_date: body.academic_date,
        reason: body.reason,
        leave_request_id: body.leave_request ?? null,
        status: "PENDING",
      },
      include: subInclude,
    });

    await recordAuditLog({
      actorId: request.user!.id,
      action: AuditAction.CREATE,
      entityType: "SubstituteRequest",
      entityId: obj.id,
      afterState: { academic_date: obj.academic_date, timetable_session_id: session.id },
      request,
    });
    return reply.status(201).send(serializeSubRequest(obj));
  });

  app.post(
    "/:pk/review/",
    { preHandler: [requireDepartmentAdminOrAbove] },
    async (request) => {
      const { pk } = request.params as { pk: string };
      const univIds = getScopedUniversityIds(request.user!);
      const deptIds = getScopedDepartmentIds(request.user!);

      const subReq = await prisma.substituteRequest.findFirst({
        where: {
          id: pk,
          ...(univIds !== null
            ? { requesting_staff: { university_id: { in: Array.from(univIds) } } }
            : {}),
        },
        include: {
          timetable_session: {
            include: { timetable_version: { include: { class_section: { include: { course: true } } } } },
          },
        },
      });
      if (!subReq) throw new NotFoundError("Substitute request not found.");
      if (
        deptIds !== null &&
        !deptIds.has(subReq.timetable_session.timetable_version.class_section.course.department_id)
      ) {
        throw new PermissionDeniedError("Cannot review substitute request for another department.");
      }

      const body = subReviewSchema.parse(request.body);
      const updated = await reviewSubstituteRequest({
        subRequestId: subReq.id,
        decision: body.decision,
        reviewerId: request.user!.id,
        remarks: body.remarks,
        request,
      });
      return serializeSubRequest(updated);
    }
  );
}
