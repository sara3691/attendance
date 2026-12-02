import type { FastifyInstance } from "fastify";
import { buildPaginatedResponse, parsePagination } from "../../common/pagination.js";
import { prisma } from "../../db/prisma.js";
import { getScopedUniversityIds, requireUniversityAdmin } from "../accounts/permissions.js";

export async function auditRoutes(app: FastifyInstance) {
  app.get("/", { preHandler: [requireUniversityAdmin] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as { action?: string; entity_type?: string };
    const univIds = getScopedUniversityIds(request.user!);

    const where = {
      ...(univIds !== null
        ? {
            OR: [
              { university_id: { in: Array.from(univIds) } },
              {
                university_id: null,
                actor: {
                  role_assignments: {
                    some: { is_active: true, university_id: { in: Array.from(univIds) } },
                  },
                },
              },
            ],
          }
        : {}),
      ...(q.action ? { action: q.action } : {}),
      ...(q.entity_type ? { entity_type: { contains: q.entity_type.trim() } } : {}),
    };

    const [count, rows] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        include: { actor: { select: { username: true, full_name: true } } },
        orderBy: { created_at: "desc" },
        skip,
        take,
      }),
    ]);

    return buildPaginatedResponse({
      count,
      results: rows.map((a) => ({
        id: a.id,
        actor: a.actor_id,
        actor_username: a.actor?.username ?? null,
        actor_name: a.actor?.full_name ?? null,
        action: a.action,
        entity_type: a.entity_type,
        entity_id: a.entity_id,
        before_state: a.before_state,
        after_state: a.after_state,
        reason: a.reason,
        ip_address: a.ip_address,
        request_id: a.request_id,
        created_at: a.created_at.toISOString(),
      })),
      page,
      pageSize,
      request,
    });
  });
}
