import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { isValidCalendarDate } from "../../common/timezone.js";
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
import { cancelSessionsBlockedByHoliday, reviewLeaveRequest } from "./holidays.service.js";

const leaveCreateSchema = z.object({
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  leave_type: z.enum(["CASUAL", "MEDICAL", "ON_DUTY", "EARNED", "OTHER"]).default("CASUAL"),
  reason: z.string().min(1),
});

const leaveReviewSchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
  review_remarks: z.string().optional().default(""),
});

const holidayCreateSchema = z.object({
  university: z.string().uuid(),
  department: z.string().uuid().nullable().optional(),
  class_section: z.string().uuid().nullable().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  holiday_type: z
    .enum(["FULL_DAY", "HALF_DAY_MORNING", "HALF_DAY_AFTERNOON", "SPECIAL_WORKING_DAY"])
    .default("FULL_DAY"),
  title: z.string().min(1).max(150),
  description: z.string().optional().default(""),
});

function serializeLeave(l: {
  id: string;
  staff_id: string;
  start_date: string;
  end_date: string;
  leave_type: string;
  reason: string;
  status: string;
  reviewed_by_id: string | null;
  reviewed_at: Date | null;
  review_remarks: string;
  created_at: Date;
  staff: { employee_code: string; user: { full_name: string } };
}) {
  return {
    id: l.id,
    staff: l.staff_id,
    staff_name: l.staff.user.full_name,
    staff_employee_code: l.staff.employee_code,
    start_date: l.start_date,
    end_date: l.end_date,
    leave_type: l.leave_type,
    reason: l.reason,
    status: l.status,
    reviewed_by: l.reviewed_by_id,
    reviewed_at: l.reviewed_at?.toISOString() ?? null,
    review_remarks: l.review_remarks,
    created_at: l.created_at.toISOString(),
  };
}

export async function holidaysRoutes(app: FastifyInstance) {
  app.get("/leaves/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const roles = getUserRoles(request.user!);
    let where: Record<string, unknown> = {};
    if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
      where = { staff: { user_id: request.user!.id } };
    } else {
      const univIds = getScopedUniversityIds(request.user!);
      const deptIds = getScopedDepartmentIds(request.user!);
      where = {
        staff: {
          ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
          ...(deptIds !== null ? { department_id: { in: Array.from(deptIds) } } : {}),
        },
      };
    }
    const [count, rows] = await Promise.all([
      prisma.leaveRequest.count({ where }),
      prisma.leaveRequest.findMany({
        where,
        include: { staff: { include: { user: { select: { full_name: true } } } } },
        orderBy: { created_at: "desc" },
        skip,
        take,
      }),
    ]);
    return buildPaginatedResponse({
      count,
      results: rows.map(serializeLeave),
      page,
      pageSize,
      request,
    });
  });

  app.post("/leaves/", { preHandler: [requireTeachingStaffOrAbove] }, async (request, reply) => {
    const body = leaveCreateSchema.parse(request.body);
    if (!isValidCalendarDate(body.start_date) || !isValidCalendarDate(body.end_date)) {
      throw new ValidationError("Start and end dates must be valid calendar dates.");
    }
    if (body.end_date < body.start_date) {
      throw new ValidationError({ end_date: "End date cannot be before start date." });
    }
    const staffProfile = await prisma.staffProfile.findFirst({
      where: { user_id: request.user!.id, is_deleted: false },
    });
    if (!staffProfile) {
      throw new ValidationError("Authenticated user does not have an active StaffProfile.");
    }
    const obj = await prisma.leaveRequest.create({
      data: {
        staff_id: staffProfile.id,
        start_date: body.start_date,
        end_date: body.end_date,
        leave_type: body.leave_type,
        reason: body.reason,
      },
      include: { staff: { include: { user: { select: { full_name: true } } } } },
    });
    await recordAuditLog({
      actorId: request.user!.id,
      action: AuditAction.CREATE,
      entityType: "LeaveRequest",
      entityId: obj.id,
      afterState: { start_date: obj.start_date, end_date: obj.end_date },
      request,
    });
    return reply.status(201).send(serializeLeave(obj));
  });

  app.post(
    "/leaves/:pk/review/",
    { preHandler: [requireDepartmentAdminOrAbove] },
    async (request) => {
      const { pk } = request.params as { pk: string };
      const univIds = getScopedUniversityIds(request.user!);
      const deptIds = getScopedDepartmentIds(request.user!);
      const leaveReq = await prisma.leaveRequest.findFirst({
        where: {
          id: pk,
          ...(univIds !== null ? { staff: { university_id: { in: Array.from(univIds) } } } : {}),
        },
        include: { staff: true },
      });
      if (!leaveReq) throw new NotFoundError("Leave request not found.");
      if (deptIds !== null && !deptIds.has(leaveReq.staff.department_id)) {
        throw new PermissionDeniedError("Cannot review leave request for another department.");
      }
      const body = leaveReviewSchema.parse(request.body);
      const updated = await reviewLeaveRequest({
        leaveId: leaveReq.id,
        decision: body.decision,
        reviewerId: request.user!.id,
        remarks: body.review_remarks,
        request,
      });
      return serializeLeave(updated);
    }
  );

  app.get("/holidays/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const univIds = getScopedUniversityIds(request.user!);
    const where = {
      is_deleted: false,
      ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
    };
    const [count, rows] = await Promise.all([
      prisma.holiday.count({ where }),
      prisma.holiday.findMany({
        where,
        include: {
          department: { select: { name: true } },
          class_section: { select: { name: true } },
        },
        orderBy: { date: "desc" },
        skip,
        take,
      }),
    ]);
    return buildPaginatedResponse({
      count,
      results: rows.map((h) => ({
        id: h.id,
        university: h.university_id,
        department: h.department_id,
        department_name: h.department?.name ?? null,
        class_section: h.class_section_id,
        class_section_name: h.class_section?.name ?? null,
        date: h.date,
        holiday_type: h.holiday_type,
        title: h.title,
        description: h.description,
        created_at: h.created_at.toISOString(),
      })),
      page,
      pageSize,
      request,
    });
  });

  app.post("/holidays/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const body = holidayCreateSchema.parse(request.body);
    if (!isValidCalendarDate(body.date)) {
      throw new ValidationError({ date: "Invalid calendar date." });
    }
    const univ = await prisma.university.findFirst({
      where: { id: body.university, is_deleted: false },
    });
    if (!univ) throw new NotFoundError("University not found.");
    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(body.university)) {
      throw new PermissionDeniedError("Cannot declare holidays for another university.");
    }
    const deptIds = getScopedDepartmentIds(request.user!);
    if (deptIds !== null) {
      if (!body.department || !deptIds.has(body.department)) {
        throw new PermissionDeniedError(
          "Department Admin can only declare holidays for their own department."
        );
      }
    }
    if (body.department) {
      const dept = await prisma.department.findFirst({ where: { id: body.department, is_deleted: false } });
      if (!dept || dept.university_id !== body.university) {
        throw new ValidationError({ department: "Department must belong to the selected university." });
      }
      if (body.class_section) {
        const cls = await prisma.classSection.findFirst({
          where: { id: body.class_section, is_deleted: false },
          include: { course: true },
        });
        if (!cls || cls.course.department_id !== dept.id) {
          throw new ValidationError({
            class_section: "Class section must belong to the selected department.",
          });
        }
      }
    }

    const dup = await prisma.holiday.findFirst({
      where: {
        university_id: body.university,
        department_id: body.department ?? null,
        class_section_id: body.class_section ?? null,
        date: body.date,
        is_deleted: false,
      },
    });
    if (dup) {
      throw new ValidationError({ date: "An active holiday already exists for this scope on that date." });
    }

    const { obj, autoCancelled } = await prisma.$transaction(async (tx) => {
      const created = await tx.holiday.create({
        data: {
          university_id: body.university,
          department_id: body.department ?? null,
          class_section_id: body.class_section ?? null,
          date: body.date,
          holiday_type: body.holiday_type,
          title: body.title.trim(),
          description: body.description,
          created_by_id: request.user!.id,
        },
        include: {
          department: { select: { name: true } },
          class_section: { select: { name: true } },
        },
      });
      await recordAuditLog({
        actorId: request.user!.id,
        universityId: body.university,
        action: AuditAction.CREATE,
        entityType: "Holiday",
        entityId: created.id,
        afterState: { date: created.date, holiday_type: created.holiday_type, title: created.title },
        request,
        tx,
      });
      const cancelledCount = await cancelSessionsBlockedByHoliday({
        holiday: created,
        actorId: request.user!.id,
        request,
        tx,
      });
      return { obj: created, autoCancelled: cancelledCount };
    });
    return reply.status(201).send({
      id: obj.id,
      university: obj.university_id,
      department: obj.department_id,
      department_name: obj.department?.name ?? null,
      class_section: obj.class_section_id,
      class_section_name: obj.class_section?.name ?? null,
      date: obj.date,
      holiday_type: obj.holiday_type,
      title: obj.title,
      description: obj.description,
      auto_cancelled_sessions: autoCancelled,
      created_at: obj.created_at.toISOString(),
    });
  });

  app.delete("/holidays/:pk/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const { pk } = request.params as { pk: string };
    const univIds = getScopedUniversityIds(request.user!);
    const existing = await prisma.holiday.findFirst({
      where: {
        id: pk,
        is_deleted: false,
        ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
      },
    });
    if (!existing) throw new NotFoundError("Holiday not found.");
    const deptIds = getScopedDepartmentIds(request.user!);
    if (deptIds !== null && (!existing.department_id || !deptIds.has(existing.department_id))) {
      throw new PermissionDeniedError("Cannot delete university-wide or other department holidays.");
    }
    await prisma.holiday.update({
      where: { id: existing.id },
      data: { is_deleted: true, deleted_at: new Date(), deleted_by_id: request.user!.id },
    });
    return reply.status(204).send();
  });
}
