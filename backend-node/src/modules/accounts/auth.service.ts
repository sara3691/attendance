import crypto from "node:crypto";
import argon2 from "argon2";
import jwt from "jsonwebtoken";
import { env } from "../../config/env.js";
import { AuthenticationError, ValidationError } from "../../common/errors.js";
import { prisma } from "../../db/prisma.js";
import { AuditAction, recordAuditLog } from "../audit/audit.service.js";
import type { FastifyRequest } from "fastify";
import { RoleChoices, type AuthenticatedUser } from "./permissions.js";

export const MAX_FAILED_LOGIN_ATTEMPTS = 5;
export const LOCKOUT_DURATION_MINUTES = 15;
const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
const AUTH_CACHE_TTL_MS = 5000;
const AUTH_CACHE_MAX_ENTRIES = 500;

interface CachedAuthEntry {
  user: AuthenticatedUser;
  sessionExpiresAtMs?: number;
  cachedAtMs: number;
}

const sessionAuthCache = new Map<string, CachedAuthEntry>();
const jwtUserCache = new Map<string, CachedAuthEntry>();

export function invalidateAuthCache(opts?: { userId?: string; sessionId?: string }): void {
  if (!opts || (!opts.userId && !opts.sessionId)) {
    sessionAuthCache.clear();
    jwtUserCache.clear();
    return;
  }
  if (opts.sessionId) {
    sessionAuthCache.delete(opts.sessionId);
  }
  if (opts.userId) {
    jwtUserCache.delete(opts.userId);
    for (const [sid, entry] of sessionAuthCache.entries()) {
      if (entry.user.id === opts.userId) {
        sessionAuthCache.delete(sid);
      }
    }
  }
}

function setBoundedCache(
  cache: Map<string, CachedAuthEntry>,
  key: string,
  entry: CachedAuthEntry
): void {
  if (cache.size >= AUTH_CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
  cache.set(key, entry);
}

const COMMON_PASSWORDS = new Set([
  "password",
  "1234567890",
  "123456789",
  "qwerty123",
  "password123",
  "admin12345",
  "welcome123",
  "letmein123",
]);

export function validatePasswordStrength(
  password: string,
  userInfo?: { username?: string; email?: string; full_name?: string }
): void {
  if (!password || password.length < 10) {
    throw new ValidationError({ new_password: "Password must be at least 10 characters long." });
  }
  if (/^\d+$/.test(password)) {
    throw new ValidationError({ new_password: "Password cannot be entirely numeric." });
  }
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) {
    throw new ValidationError({ new_password: "This password is too common." });
  }
  if (userInfo) {
    const tokens = [
      userInfo.username,
      userInfo.email?.split("@")[0],
      ...(userInfo.full_name?.split(/\s+/) || []),
    ]
      .filter((t): t is string => Boolean(t && t.length >= 3))
      .map((t) => t.toLowerCase());
    if (tokens.some((tok) => lower.includes(tok))) {
      throw new ValidationError({ new_password: "Password is too similar to user information." });
    }
  }
}

export async function hashPassword(plain: string): Promise<string> {
  return argon2.hash(plain, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 1,
  });
}

export async function verifyPassword(storedHash: string, plain: string): Promise<boolean> {
  // Support standard Argon2id hashes ($argon2id$...) directly
  if (storedHash.startsWith("$argon2")) {
    return argon2.verify(storedHash, plain);
  }
  // Support Django argon2 prefix (argon2$argon2id$...) if migrating from Django DB
  if (storedHash.startsWith("argon2$argon2")) {
    return argon2.verify(storedHash.slice("argon2".length), plain);
  }
  return false;
}

export function computeSessionAuthHash(passwordHash: string): string {
  return crypto
    .createHmac("sha256", env.secretKey)
    .update(passwordHash)
    .digest("hex");
}

export function serializeUserMe(user: AuthenticatedUser) {
  const roles = user.is_superuser
    ? [RoleChoices.SUPER_ADMIN]
    : Array.from(
        new Set(user.role_assignments.filter((r) => r.is_active).map((r) => r.role))
      );

  return {
    id: user.id,
    username: user.username,
    email: user.email,
    full_name: user.full_name,
    is_active: user.is_active,
    roles,
    role_assignments: user.role_assignments.map((r) => ({
      id: r.id,
      role: r.role,
      university_id: r.university_id,
      department_id: r.department_id,
      is_active: r.is_active,
    })),
  };
}

export function serializeUserList(user: AuthenticatedUser) {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    full_name: user.full_name,
    is_active: user.is_active,
    role_assignments: user.role_assignments.map((r) => ({
      id: r.id,
      role: r.role,
      university_id: r.university_id,
      department_id: r.department_id,
      is_active: r.is_active,
    })),
    created_at: user.created_at.toISOString(),
  };
}

export async function findUserByIdentifierCaseInsensitive(
  identifier: string
): Promise<AuthenticatedUser | null> {
  const clean = identifier.trim();
  if (!clean) return null;

  // Fast exact lookup first
  const exact = await prisma.user.findFirst({
    where: { OR: [{ username: clean }, { email: clean.toLowerCase() }] },
    include: { role_assignments: true },
  });
  if (exact) return exact;

  // Parameterized SQL case-insensitive lookup for 1 row (no full-table scan)
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM accounts_user
    WHERE LOWER(username) = LOWER(${clean}) OR LOWER(email) = LOWER(${clean})
    ORDER BY created_at ASC
    LIMIT 1
  `;
  const hit = rows[0];
  if (!hit) return null;
  return prisma.user.findUnique({
    where: { id: hit.id },
    include: { role_assignments: true },
  });
}

export async function recordFailedLoginAttempt(user: {
  id: string;
  failed_login_attempts: number;
  locked_until: Date | null;
}) {
  const lockExpired = Boolean(user.locked_until && user.locked_until.getTime() <= Date.now());
  if (lockExpired) {
    await prisma.user.update({
      where: { id: user.id },
      data: { failed_login_attempts: 1, locked_until: null },
    });
    return;
  }
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { failed_login_attempts: { increment: 1 } },
    select: { failed_login_attempts: true, locked_until: true },
  });
  if (updated.failed_login_attempts >= MAX_FAILED_LOGIN_ATTEMPTS && !updated.locked_until) {
    await prisma.user.update({
      where: { id: user.id },
      data: {
        locked_until: new Date(Date.now() + LOCKOUT_DURATION_MINUTES * 60 * 1000),
      },
    });
  }
}

export async function authenticateAndCreateSession(opts: {
  identifier: string;
  password: string;
  request: FastifyRequest;
}) {
  const candidate = await findUserByIdentifierCaseInsensitive(opts.identifier);

  if (candidate?.locked_until && candidate.locked_until.getTime() > Date.now()) {
    throw new AuthenticationError(
      "Account is temporarily locked due to repeated failed login attempts."
    );
  }

  const valid = candidate ? await verifyPassword(candidate.password, opts.password) : false;

  if (!candidate || !valid) {
    if (candidate && candidate.is_active) {
      await recordFailedLoginAttempt(candidate);
    }
    throw new AuthenticationError("Invalid credentials.");
  }

  if (!candidate.is_active) {
    throw new AuthenticationError("Invalid credentials.");
  }

  await prisma.user.update({
    where: { id: candidate.id },
    data: {
      failed_login_attempts: 0,
      locked_until: null,
      last_login: new Date(),
    },
  });

  const sessionId = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + env.sessionCookieAgeSeconds * 1000);
  const authHash = computeSessionAuthHash(candidate.password);
  const ip = opts.request.ip || null;

  await prisma.userSession.create({
    data: {
      id: sessionId,
      user_id: candidate.id,
      auth_hash: authHash,
      ip_address: ip,
      user_agent: String(opts.request.headers["user-agent"] || "").slice(0, 255),
      expires_at: expiresAt,
    },
  });

  await recordAuditLog({
    actorId: candidate.id,
    action: AuditAction.LOGIN,
    entityType: "User",
    entityId: candidate.id,
    afterState: { username: candidate.username },
    request: opts.request,
  });

  return { user: candidate, sessionId, expiresAt };
}

export async function logoutSession(opts: {
  sessionId: string | null;
  user: AuthenticatedUser | null;
  request: FastifyRequest;
}) {
  if (opts.user) {
    await recordAuditLog({
      actorId: opts.user.id,
      action: AuditAction.LOGOUT,
      entityType: "User",
      entityId: opts.user.id,
      request: opts.request,
    });
  }
  if (opts.sessionId) {
    invalidateAuthCache({ sessionId: opts.sessionId, userId: opts.user?.id });
    await prisma.userSession.deleteMany({ where: { id: opts.sessionId } });
  } else if (opts.user) {
    invalidateAuthCache({ userId: opts.user.id });
  }
}

export async function changeUserPassword(opts: {
  user: AuthenticatedUser;
  currentPassword: string;
  newPassword: string;
  currentSessionId: string | null;
}) {
  const ok = await verifyPassword(opts.user.password, opts.currentPassword);
  if (!ok) {
    throw new ValidationError({ current_password: "Current password is incorrect." });
  }
  validatePasswordStrength(opts.newPassword, opts.user);
  const nextHash = await hashPassword(opts.newPassword);
  const nextAuthHash = computeSessionAuthHash(nextHash);

  invalidateAuthCache({ userId: opts.user.id });
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: opts.user.id },
      data: { password: nextHash, password_changed_at: new Date() },
    });
    // Preserve current session via updated auth_hash; invalidate any other old sessions
    if (opts.currentSessionId) {
      await tx.userSession.updateMany({
        where: { id: opts.currentSessionId, user_id: opts.user.id },
        data: { auth_hash: nextAuthHash },
      });
      await tx.userSession.deleteMany({
        where: { user_id: opts.user.id, id: { not: opts.currentSessionId } },
      });
    } else {
      await tx.userSession.deleteMany({ where: { user_id: opts.user.id } });
    }
    await recordAuditLog({
      actorId: opts.user.id,
      action: AuditAction.UPDATE,
      entityType: "UserPasswordChange",
      entityId: opts.user.id,
      tx,
    });
  });
}

export async function adminResetUserPassword(opts: {
  targetUserId: string;
  newPassword: string;
  actor: AuthenticatedUser;
  reason?: string;
  request?: FastifyRequest;
}) {
  const targetUser = await prisma.user.findUnique({ where: { id: opts.targetUserId } });
  if (!targetUser) {
    throw new ValidationError("User not found.");
  }
  validatePasswordStrength(opts.newPassword, targetUser);
  const nextHash = await hashPassword(opts.newPassword);

  invalidateAuthCache({ userId: targetUser.id });
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: targetUser.id },
      data: {
        password: nextHash,
        password_changed_at: new Date(),
        failed_login_attempts: 0,
        locked_until: null,
      },
    });
    await tx.userSession.deleteMany({ where: { user_id: targetUser.id } });
    await recordAuditLog({
      actorId: opts.actor.id,
      action: AuditAction.UPDATE,
      entityType: "UserPasswordReset",
      entityId: targetUser.id,
      afterState: { username: targetUser.username, account_unlocked: true },
      reason: opts.reason || "Admin password reset",
      request: opts.request,
      tx,
    });
  });
  return targetUser;
}

export async function createUserWithRole(opts: {
  email: string;
  username: string;
  full_name: string;
  password: string;
  role?: string;
  university_id?: string | null;
  department_id?: string | null;
}): Promise<AuthenticatedUser> {
  const cleanUsername = opts.username.trim();
  const cleanEmail = opts.email.trim().toLowerCase();
  const existingCi = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM accounts_user
    WHERE LOWER(username) = LOWER(${cleanUsername}) OR LOWER(email) = LOWER(${cleanEmail})
    LIMIT 1
  `;
  if (existingCi.length > 0) {
    throw new ValidationError("A user with this username or email already exists.");
  }

  validatePasswordStrength(opts.password, opts);
  const passwordHash = await hashPassword(opts.password);
  const isSuper = opts.role === RoleChoices.SUPER_ADMIN;

  return prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email: cleanEmail,
        username: cleanUsername,
        full_name: opts.full_name.trim(),
        password: passwordHash,
        is_superuser: isSuper,
        is_staff: isSuper,
        role_assignments: {
          create: {
            role: opts.role || RoleChoices.TEACHING_STAFF,
            university_id: opts.university_id ?? null,
            department_id: opts.department_id ?? null,
            is_active: true,
          },
        },
      },
      include: { role_assignments: true },
    });
    return user;
  });
}

export interface JwtPayload {
  sub: string;
  type: "access" | "refresh";
  jti: string;
  issued_at_ms?: number;
  iat?: number;
  exp?: number;
}

export function issueJwtPair(userId: string, issuedAtMs = Date.now()) {
  const accessJti = crypto.randomUUID();
  const refreshJti = crypto.randomUUID();
  const access = jwt.sign(
    { sub: userId, type: "access", jti: accessJti, issued_at_ms: issuedAtMs } satisfies JwtPayload,
    env.secretKey,
    { algorithm: "HS256", expiresIn: ACCESS_TOKEN_TTL_SECONDS }
  );
  const refresh = jwt.sign(
    { sub: userId, type: "refresh", jti: refreshJti, issued_at_ms: issuedAtMs } satisfies JwtPayload,
    env.secretKey,
    { algorithm: "HS256", expiresIn: REFRESH_TOKEN_TTL_SECONDS }
  );
  return { access, refresh };
}

function isTokenRevokedByPasswordChange(decoded: JwtPayload, passwordChangedAt: Date | null): boolean {
  if (!passwordChangedAt) return false;
  const issuedMs = decoded.issued_at_ms ?? (decoded.iat ? decoded.iat * 1000 : 0);
  return issuedMs < passwordChangedAt.getTime();
}

export async function refreshJwtPair(refreshToken: string) {
  let decoded: JwtPayload;
  try {
    decoded = jwt.verify(refreshToken, env.secretKey, { algorithms: ["HS256"] }) as JwtPayload;
  } catch {
    throw new AuthenticationError("Invalid or expired refresh token.");
  }
  if (decoded.type !== "refresh" || !decoded.sub || !decoded.jti) {
    throw new AuthenticationError("Invalid refresh token type.");
  }
  const blacklisted = await prisma.blacklistedToken.findUnique({ where: { jti: decoded.jti } });
  if (blacklisted) {
    throw new AuthenticationError("Token has been blacklisted.");
  }
  const user = await prisma.user.findUnique({ where: { id: decoded.sub } });
  if (!user || !user.is_active) {
    throw new AuthenticationError("User not found or inactive.");
  }
  if (isTokenRevokedByPasswordChange(decoded, user.password_changed_at)) {
    throw new AuthenticationError("Token invalidated due to password change.");
  }
  try {
    await prisma.blacklistedToken.create({
      data: {
        jti: decoded.jti,
        expires_at: decoded.exp
          ? new Date(decoded.exp * 1000)
          : new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000),
      },
    });
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      throw new AuthenticationError("Token has already been used.");
    }
    throw err;
  }
  return issueJwtPair(user.id);
}

export async function authenticateWithJwt(token: string): Promise<AuthenticatedUser> {
  let decoded: JwtPayload;
  try {
    decoded = jwt.verify(token, env.secretKey, { algorithms: ["HS256"] }) as JwtPayload;
  } catch {
    throw new AuthenticationError("Invalid or expired token.");
  }
  if (decoded.type !== "access" || !decoded.sub) {
    throw new AuthenticationError("Invalid token type.");
  }
  const now = Date.now();
  if (!env.isTest) {
    const cached = jwtUserCache.get(decoded.sub);
    if (cached && now - cached.cachedAtMs < AUTH_CACHE_TTL_MS) {
      if (isTokenRevokedByPasswordChange(decoded, cached.user.password_changed_at)) {
        jwtUserCache.delete(decoded.sub);
        throw new AuthenticationError("Token invalidated due to password change.");
      }
      return cached.user;
    }
  }
  const user = await prisma.user.findUnique({
    where: { id: decoded.sub },
    include: { role_assignments: true },
  });
  if (!user || !user.is_active) {
    throw new AuthenticationError("User account is inactive or missing.");
  }
  if (isTokenRevokedByPasswordChange(decoded, user.password_changed_at)) {
    throw new AuthenticationError("Token invalidated due to password change.");
  }
  if (!env.isTest) {
    setBoundedCache(jwtUserCache, decoded.sub, { user, cachedAtMs: now });
  }
  return user;
}

export async function authenticateWithSessionCookie(
  sessionId: string
): Promise<AuthenticatedUser | null> {
  const now = Date.now();
  if (!env.isTest) {
    const cached = sessionAuthCache.get(sessionId);
    if (cached && now - cached.cachedAtMs < AUTH_CACHE_TTL_MS) {
      if (cached.sessionExpiresAtMs && cached.sessionExpiresAtMs <= now) {
        sessionAuthCache.delete(sessionId);
      } else if (cached.user.is_active) {
        return cached.user;
      }
    }
  }

  const session = await prisma.userSession.findUnique({
    where: { id: sessionId },
    include: {
      user: {
        include: { role_assignments: true },
      },
    },
  });
  if (!session) return null;
  const expiresAtMs = session.expires_at.getTime();
  if (expiresAtMs <= now) {
    await prisma.userSession.deleteMany({ where: { id: sessionId } });
    return null;
  }
  if (!session.user.is_active) return null;
  const expectedAuthHash = computeSessionAuthHash(session.user.password);
  if (session.auth_hash !== expectedAuthHash) {
    return null;
  }
  if (!env.isTest) {
    setBoundedCache(sessionAuthCache, sessionId, {
      user: session.user,
      sessionExpiresAtMs: expiresAtMs,
      cachedAtMs: now,
    });
  }
  return session.user;
}
