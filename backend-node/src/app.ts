import crypto from "node:crypto";
import compress from "@fastify/compress";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import { env } from "./config/env.js";
import { fastifyErrorHandler } from "./common/errors.js";
import { requestContext } from "./common/requestContext.js";
import { prisma } from "./db/prisma.js";
import { academicsRoutes } from "./modules/academics/academics.routes.js";
import { accountsRoutes } from "./modules/accounts/accounts.routes.js";
import { registerAuthHooks } from "./modules/accounts/auth.plugin.js";
import { attendanceRoutes } from "./modules/attendance/attendance.routes.js";
import { auditRoutes } from "./modules/audit/audit.routes.js";
import { departmentsRoutes } from "./modules/departments/departments.routes.js";
import { holidaysRoutes } from "./modules/holidays/holidays.routes.js";
import { importsRoutes } from "./modules/imports/imports.routes.js";
import { assessmentRoutes } from "./modules/internal_assessment/assessment.routes.js";
import { notificationsRoutes } from "./modules/notifications/notifications.routes.js";
import { reportsRoutes } from "./modules/reports/reports.routes.js";
import { rulesRoutes } from "./modules/rules_engine/rules.routes.js";
import { staffRoutes } from "./modules/staff/staff.routes.js";
import { studentsRoutes } from "./modules/students/students.routes.js";
import { subjectsRoutes } from "./modules/subjects/subjects.routes.js";
import { substitutionsRoutes } from "./modules/substitutions/substitutions.routes.js";
import { timetableRoutes } from "./modules/timetable/timetable.routes.js";
import { universityRoutes } from "./modules/university/university.routes.js";

export async function buildApp(opts?: { logger?: boolean; rateLimitMax?: number }): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts?.logger ?? (env.nodeEnv !== "test"),
    trustProxy: true,
    routerOptions: { ignoreTrailingSlash: true },
    bodyLimit: 12 * 1024 * 1024,
    genReqId: (req) => {
      const incoming = req.headers["x-request-id"];
      const val = Array.isArray(incoming) ? incoming[0] : incoming;
      return val ? val.slice(0, 64) : crypto.randomUUID().replace(/-/g, "");
    },
  });

  // Request-scoped correlation ID via AsyncLocalStorage + X-Request-ID header
  app.addHook("onRequest", (request, reply, done) => {
    reply.header("X-Request-ID", request.id);
    requestContext.run({ requestId: request.id }, done);
  });

  app.setErrorHandler(fastifyErrorHandler);

  await app.register(helmet, {
    frameguard: { action: "deny" },
    noSniff: true,
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
    contentSecurityPolicy: false,
  });

  await app.register(cors, {
    origin: env.corsAllowedOrigins,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-CSRFToken", "X-Request-ID"],
  });

  await app.register(cookie);
  await app.register(compress, { global: true, threshold: 1024 });
  await app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024, files: 1 } });

  // Register auth hooks BEFORE rateLimit so req.user is populated for keyGenerator
  registerAuthHooks(app);

  await app.register(rateLimit, {
    global: true,
    max: opts?.rateLimitMax ?? (env.isTest ? 5000 : 300),
    timeWindow: "1 minute",
    keyGenerator: (req) => req.user?.id || req.ip,
    errorResponseBuilder: (_req, context) => ({
      statusCode: 429,
      error: {
        code: "RATE_LIMIT_EXCEEDED",
        message: `Rate limit exceeded, retry in ${Math.ceil(context.ttl / 1000)}s.`,
        details: {},
        request_id: _req.id,
      },
    }),
  });

  // Health Probes (unauthenticated)
  app.get("/api/v1/health/live/", async () => ({ status: "ok" }));
  app.get("/api/v1/health/ready/", async (_req, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return { status: "ready", database: "connected" };
    } catch {
      return reply.status(503).send({ status: "not_ready", database: "unavailable" });
    }
  });

  // Domain API Routes (exact parity with Django config/urls.py)
  await app.register(accountsRoutes, { prefix: "/api/v1/auth" });
  await app.register(universityRoutes, { prefix: "/api/v1/universities" });
  await app.register(departmentsRoutes, { prefix: "/api/v1/departments" });
  await app.register(academicsRoutes, { prefix: "/api/v1" });
  await app.register(staffRoutes, { prefix: "/api/v1/staff" });
  await app.register(studentsRoutes, { prefix: "/api/v1/students" });
  await app.register(importsRoutes, { prefix: "/api/v1/imports" });
  await app.register(subjectsRoutes, { prefix: "/api/v1" });
  await app.register(timetableRoutes, { prefix: "/api/v1/timetable" });
  await app.register(holidaysRoutes, { prefix: "/api/v1" });
  await app.register(substitutionsRoutes, { prefix: "/api/v1/substitutions" });
  await app.register(attendanceRoutes, { prefix: "/api/v1/attendance" });
  await app.register(rulesRoutes, { prefix: "/api/v1/rules" });
  await app.register(assessmentRoutes, { prefix: "/api/v1/assessments" });
  await app.register(reportsRoutes, { prefix: "/api/v1/reports" });
  await app.register(auditRoutes, { prefix: "/api/v1/audit-logs" });
  await app.register(notificationsRoutes, { prefix: "/api/v1/notifications" });

  return app;
}
