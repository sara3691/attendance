import type { FastifyRequest } from "fastify";
import { Prisma } from "@prisma/client";
import { getCurrentRequestId } from "../../common/requestContext.js";
import { prisma } from "../../db/prisma.js";

export const AuditAction = {
  CREATE: "CREATE",
  UPDATE: "UPDATE",
  DELETE: "DELETE",
  LOGIN: "LOGIN",
  LOGOUT: "LOGOUT",
  APPROVE: "APPROVE",
  REJECT: "REJECT",
  CORRECT_ATTENDANCE: "CORRECT_ATTENDANCE",
  FINALIZE: "FINALIZE",
  RECALCULATE: "RECALCULATE",
  IMPORT: "IMPORT",
  EXPORT: "EXPORT",
  PROMOTE: "PROMOTE",
} as const;

export async function recordAuditLog(opts: {
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  beforeState?: unknown;
  afterState?: unknown;
  reason?: string;
  request?: FastifyRequest;
  tx?: Prisma.TransactionClient;
}) {
  const client = opts.tx ?? prisma;
  const ip = opts.request
    ? (opts.request.headers["x-forwarded-for"] as string | undefined)?.split(",")[0]?.trim() ||
      opts.request.ip ||
      null
    : null;
  const requestId = opts.request?.id || getCurrentRequestId();

  return client.auditLog.create({
    data: {
      actor_id: opts.actorId ?? null,
      action: opts.action,
      entity_type: opts.entityType,
      entity_id: String(opts.entityId),
      before_state:
        opts.beforeState !== undefined ? (opts.beforeState as Prisma.InputJsonValue) : Prisma.JsonNull,
      after_state:
        opts.afterState !== undefined ? (opts.afterState as Prisma.InputJsonValue) : Prisma.JsonNull,
      reason: opts.reason ?? "",
      ip_address: ip,
      request_id: String(requestId).slice(0, 64),
    },
  });
}
