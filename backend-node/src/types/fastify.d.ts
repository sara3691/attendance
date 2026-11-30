import type { AuthenticatedUser } from "../modules/accounts/permissions.js";

declare module "fastify" {
  interface FastifyRequest {
    user: AuthenticatedUser | null;
    authMethod: "session" | "jwt" | null;
    sessionId: string | null;
  }
}
