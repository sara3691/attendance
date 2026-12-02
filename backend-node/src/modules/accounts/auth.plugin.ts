import crypto from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { env } from "../../config/env.js";
import { AuthenticationError, PermissionDeniedError } from "../../common/errors.js";
import { authenticateWithJwt, authenticateWithSessionCookie } from "./auth.service.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS", "TRACE"]);
const CSRF_EXEMPT_PREFIXES = ["/api/v1/auth/token", "/api/v1/health"];

function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function generateCsrfToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function registerAuthHooks(app: FastifyInstance): void {
  app.decorateRequest("user", null);
  app.decorateRequest("authMethod", null);
  app.decorateRequest("sessionId", null);

  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = null;
    request.authMethod = null;
    request.sessionId = null;

    const authHeader = request.headers.authorization;
    if (authHeader && authHeader.startsWith("Bearer ")) {
      const token = authHeader.slice(7).trim();
      if (token) {
        request.user = await authenticateWithJwt(token);
        request.authMethod = "jwt";
        return;
      }
    }

    const sessionId = request.cookies?.[env.sessionCookieName];
    if (sessionId) {
      const user = await authenticateWithSessionCookie(sessionId);
      if (user) {
        request.user = user;
        request.authMethod = "session";
        request.sessionId = sessionId;
      }
    }
  });

  // Enforce CSRF on cookie-authenticated state-changing requests (exact parity with Django CsrfViewMiddleware)
  app.addHook("preHandler", async (request: FastifyRequest) => {
    if (SAFE_METHODS.has(request.method.toUpperCase())) return;
    if (request.authMethod === "jwt") return;

    const urlPath = request.url.split("?")[0] || "/";
    if (CSRF_EXEMPT_PREFIXES.some((p) => urlPath.startsWith(p))) return;

    // Validate Origin against CSRF_TRUSTED_ORIGINS when Origin header is present
    const originHeader = request.headers.origin;
    if (originHeader && !env.csrfTrustedOrigins.includes(originHeader)) {
      throw new PermissionDeniedError("Origin verification failed.");
    }

    // Require CSRF token for session-based browser POST/PUT/PATCH/DELETE
    const hasSessionCookie = Boolean(request.cookies?.[env.sessionCookieName]);
    const isAuthLoginOrSessionAction =
      urlPath.startsWith("/api/v1/auth/login") ||
      (urlPath.startsWith("/api/v1/auth/logout") && hasSessionCookie) ||
      request.authMethod === "session" ||
      hasSessionCookie ||
      Boolean(request.cookies?.[env.csrfCookieName]);

    if (!isAuthLoginOrSessionAction) {
      // Unauthenticated browser POST with no session or CSRF cookie -> enforce CSRF or auth check
      if (!request.user) {
        throw new AuthenticationError();
      }
      return;
    }

    const cookieCsrf = request.cookies?.[env.csrfCookieName];
    const headerCsrf = request.headers["x-csrftoken"];
    const headerStr = Array.isArray(headerCsrf) ? headerCsrf[0] : headerCsrf;

    if (!cookieCsrf || !headerStr || !timingSafeEqualStrings(cookieCsrf, headerStr)) {
      throw new PermissionDeniedError("CSRF verification failed. CSRF token missing or incorrect.");
    }
  });
}
