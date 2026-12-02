import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { NotFoundError, PermissionDeniedError } from "../../common/errors.js";
import { buildPaginatedResponse, parsePagination } from "../../common/pagination.js";
import { prisma } from "../../db/prisma.js";
import { AuditAction, recordAuditLog } from "../audit/audit.service.js";
import {
  getScopedDepartmentIds,
  getScopedUniversityIds,
  requireTeachingStaffOrAbove,
  requireUniversityAdmin,
} from "../accounts/permissions.js";

const createSchema = z.object({
  university: z.string().uuid(),
  name: z.string().min(1).max(150),
  code: z.string().min(1).max(32),
  is_active: z.boolean().optional().default(true),
});

function serializeDepartment(d: {
  id: string;
  university_id: string;
  university: { name: string };
  name: string;
  code: string;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}) {
  return {
    id: d.id,
    university: d.university_id,
    university_name: d.university.name,
    name: d.name,
    code: d.code,
    is_active: d.is_active,
    created_at: d.created_at.toISOString(),
    updated_at: d.updated_at.toISOString(),
  };
}

export async function departmentsRoutes(app: FastifyInstance) {
  app.get("/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as { university?: string };
    const univIds = getScopedUniversityIds(request.user!);
    const deptIds = getScopedDepartmentIds(request.user!);

    if (q.university && univIds !== null && !univIds.has(q.university)) {
      throw new PermissionDeniedError("Cannot view departments outside your assigned university.");
    }
    const where: import("@prisma/client").Prisma.DepartmentWhereInput = {
      is_deleted: false,
      university: { is_deleted: false },
      ...(q.university
        ? { university_id: q.university }
        : univIds !== null
          ? { university_id: { in: Array.from(univIds) } }
          : {}),
      ...(deptIds !== null ? { id: { in: Array.from(deptIds) } } : {}),
    };

    const [count, rows] = await Promise.all([
      prisma.department.count({ where }),
      prisma.department.findMany({
        where,
        include: { university: { select: { name: true } } },
        orderBy: { name: "asc" },
        skip,
        take,
      }),
    ]);

    return buildPaginatedResponse({
      count,
      results: rows.map(serializeDepartment),
      page,
      pageSize,
      request,
    });
  });

  app.post("/", { preHandler: [requireUniversityAdmin] }, async (request, reply) => {
    const body = createSchema.parse(request.body);
    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(body.university)) {
      throw new PermissionDeniedError("Cannot create department in another university.");
    }
    const univ = await prisma.university.findFirst({
      where: { id: body.university, is_deleted: false },
    });
    if (!univ) throw new NotFoundError("University not found.");

    const obj = await prisma.department.create({
      data: {
        university_id: univ.id,
        name: body.name.trim(),
        code: body.code.trim().toUpperCase(),
        is_active: body.is_active,
      },
      include: { university: { select: { name: true } } },
    });
    await recordAuditLog({
      actorId: request.user!.id,
      universityId: univ.id,
      action: AuditAction.CREATE,
      entityType: "Department",
      entityId: obj.id,
      afterState: { name: obj.name, code: obj.code },
      request,
    });
    return reply.status(201).send(serializeDepartment(obj));
  });

  app.delete("/:pk/", { preHandler: [requireUniversityAdmin] }, async (request, reply) => {
    const { pk } = request.params as { pk: string };
    const univIds = getScopedUniversityIds(request.user!);
    const existing = await prisma.department.findFirst({
      where: {
        id: pk,
        is_deleted: false,
        ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
      },
    });
    if (!existing) throw new NotFoundError("Department not found.");
    await prisma.department.update({
      where: { id: existing.id },
      data: { is_deleted: true, deleted_at: new Date(), deleted_by_id: request.user!.id },
    });
    await recordAuditLog({
      actorId: request.user!.id,
      action: AuditAction.DELETE,
      entityType: "Department",
      entityId: existing.id,
      request,
    });
    return reply.status(204).send();
  });
}
