import type { FastifyInstance } from "fastify";
import { NotFoundError } from "../../common/errors.js";
import { buildPaginatedResponse, parsePagination } from "../../common/pagination.js";
import { prisma } from "../../db/prisma.js";
import { requireAuthenticated } from "../accounts/permissions.js";

function serializeNotification(n: {
  id: string;
  title: string;
  message: string;
  category: string;
  is_read: boolean;
  link: string;
  created_at: Date;
}) {
  return {
    id: n.id,
    title: n.title,
    message: n.message,
    category: n.category,
    is_read: n.is_read,
    link: n.link,
    created_at: n.created_at.toISOString(),
  };
}

export async function notificationsRoutes(app: FastifyInstance) {
  app.get("/", { preHandler: [requireAuthenticated] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const where = { recipient_id: request.user!.id };
    const rows = await prisma.notification.findMany({
      where,
      orderBy: { created_at: "desc" },
      skip,
      take,
    });
    const count =
      skip === 0 && rows.length < take
        ? rows.length
        : await prisma.notification.count({ where });
    return buildPaginatedResponse({
      count,
      results: rows.map(serializeNotification),
      page,
      pageSize,
      request,
    });
  });

  app.post("/:pk/read/", { preHandler: [requireAuthenticated] }, async (request) => {
    const { pk } = request.params as { pk: string };
    const existing = await prisma.notification.findFirst({
      where: { id: pk, recipient_id: request.user!.id },
    });
    if (!existing) throw new NotFoundError("Notification not found.");
    const updated = await prisma.notification.update({
      where: { id: existing.id },
      data: { is_read: true },
    });
    return serializeNotification(updated);
  });

  app.post("/read-all/", { preHandler: [requireAuthenticated] }, async (request) => {
    const res = await prisma.notification.updateMany({
      where: { recipient_id: request.user!.id, is_read: false },
      data: { is_read: true },
    });
    return { marked_read: res.count };
  });
}
