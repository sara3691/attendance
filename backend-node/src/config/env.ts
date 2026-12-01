import path from "node:path";
import dotenv from "dotenv";

const nodeEnv = process.env.NODE_ENV || "development";
const isTestRuntime = nodeEnv === "test" || process.env.VITEST === "true";

if (!isTestRuntime) {
  dotenv.config({ path: path.resolve(process.cwd(), ".env") });
}

function parseList(raw: string | undefined, fallback: string): string[] {
  return (raw || fallback)
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

const secretKey = process.env.SECRET_KEY || "unsafe-dev-only-change-before-production";

if (nodeEnv === "production" && secretKey === "unsafe-dev-only-change-before-production") {
  throw new Error("SECRET_KEY must be set via environment variable in production.");
}

const resolvedDatabaseUrl = isTestRuntime
  ? process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || "file:./prisma/test.db"
  : process.env.POSTGRES_URL || process.env.DATABASE_URL || "file:./dev.db";

export const env = {
  nodeEnv,
  isProd: nodeEnv === "production",
  isTest: isTestRuntime,
  port: Number(process.env.PORT || 8000),
  host: process.env.HOST || "0.0.0.0",
  databaseUrl: resolvedDatabaseUrl,
  secretKey,
  corsAllowedOrigins: parseList(
    process.env.CORS_ALLOWED_ORIGINS,
    "http://localhost:5173,http://127.0.0.1:5173"
  ),
  csrfTrustedOrigins: parseList(
    process.env.CSRF_TRUSTED_ORIGINS,
    "http://localhost:5173,http://127.0.0.1:5173"
  ),
  universityTimezone: process.env.UNIVERSITY_TIMEZONE || "Asia/Kolkata",
  privateMediaRoot: path.resolve(
    process.env.PRIVATE_MEDIA_ROOT || path.resolve(process.cwd(), "private_media")
  ),
  sessionCookieSecure:
    process.env.SESSION_COOKIE_SECURE !== undefined
      ? process.env.SESSION_COOKIE_SECURE.toLowerCase() === "true"
      : nodeEnv === "production",
  csrfCookieSecure:
    process.env.CSRF_COOKIE_SECURE !== undefined
      ? process.env.CSRF_COOKIE_SECURE.toLowerCase() === "true"
      : nodeEnv === "production",
  sessionCookieAgeSeconds: 60 * 60 * 8, // 8 hours
  sessionCookieName: "sessionid",
  csrfCookieName: "csrftoken",
};
