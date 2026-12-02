import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod";
import { getCurrentRequestId } from "./requestContext.js";

export class AppError extends Error {
  statusCode: number;
  code: string;
  details: unknown;

  constructor(
    message: string,
    statusCode = 400,
    code = "API_ERROR",
    details: unknown = {}
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class ValidationError extends AppError {
  constructor(messageOrDetails: string | Record<string, unknown>, code = "VALIDATION_ERROR") {
    if (typeof messageOrDetails === "string") {
      super(messageOrDetails, 400, code, {});
    } else {
      const detailMsg =
        typeof messageOrDetails.detail === "string"
          ? messageOrDetails.detail
          : Object.values(messageOrDetails)
              .filter((v) => v !== undefined && v !== null)
              .map((v) => (Array.isArray(v) ? (v[0] !== undefined ? String(v[0]) : "") : String(v)))
              .find((s) => s.trim().length > 0) || "Validation failed.";
      const rest = Object.fromEntries(
        Object.entries(messageOrDetails).filter(([k]) => k !== "detail")
      );
      super(detailMsg, 400, code, rest);
    }
  }
}

export class AuthenticationError extends AppError {
  constructor(message = "Authentication credentials were not provided.") {
    super(message, 401, "AUTHENTICATION_REQUIRED", {});
  }
}

export class PermissionDeniedError extends AppError {
  constructor(message = "You do not have permission to perform this action.") {
    super(message, 403, "PERMISSION_DENIED", {});
  }
}

export class NotFoundError extends AppError {
  constructor(message = "Not found.") {
    super(message, 404, "NOT_FOUND", {});
  }
}

export class ConflictError extends AppError {
  constructor(message = "A record with conflicting unique values already exists.") {
    super(message, 409, "CONFLICT", {});
  }
}

export function fastifyErrorHandler(
  err: FastifyError | AppError | ZodError | Error,
  request: FastifyRequest,
  reply: FastifyReply
) {
  const requestId = request.id || getCurrentRequestId();

  if (err instanceof AppError) {
    return reply.status(err.statusCode).send({
      error: {
        code: err.code,
        message: err.message,
        details: err.details,
        request_id: requestId,
      },
    });
  }

  if (err instanceof ZodError) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of err.issues) {
      const key = issue.path.join(".") || "non_field_errors";
      if (!fieldErrors[key]) fieldErrors[key] = [];
      fieldErrors[key].push(issue.message);
    }
    const firstMsg = err.issues[0]?.message || "Invalid input.";
    return reply.status(400).send({
      error: {
        code: "VALIDATION_ERROR",
        message: firstMsg,
        details: fieldErrors,
        request_id: requestId,
      },
    });
  }

  // Fastify rate-limit or status code errors
  const maybeFastify = err as FastifyError;
  if (maybeFastify.statusCode === 429) {
    return reply.status(429).send({
      error: {
        code: "RATE_LIMIT_EXCEEDED",
        message: maybeFastify.message || "Request was throttled.",
        details: {},
        request_id: requestId,
      },
    });
  }

  if (maybeFastify.statusCode && maybeFastify.statusCode < 500) {
    const status = maybeFastify.statusCode;
    const code =
      status === 403
        ? "PERMISSION_DENIED"
        : status === 401
          ? "AUTHENTICATION_REQUIRED"
          : status === 404
            ? "NOT_FOUND"
            : "BAD_REQUEST";
    return reply.status(status).send({
      error: {
        code,
        message: maybeFastify.message,
        details: {},
        request_id: requestId,
      },
    });
  }

  // Prisma unique constraint violation (P2002)
  const prismaCode = (err as { code?: string }).code;
  if (prismaCode === "P2002") {
    return reply.status(409).send({
      error: {
        code: "CONFLICT",
        message: "A record with conflicting unique values already exists.",
        details: {},
        request_id: requestId,
      },
    });
  }
  if (prismaCode === "P2003") {
    return reply.status(400).send({
      error: {
        code: "VALIDATION_ERROR",
        message: "Referenced related record does not exist or cannot be removed while referenced.",
        details: {},
        request_id: requestId,
      },
    });
  }
  if (prismaCode === "P2025") {
    return reply.status(404).send({
      error: {
        code: "NOT_FOUND",
        message: "Requested record was not found.",
        details: {},
        request_id: requestId,
      },
    });
  }
  if (err.name === "PrismaClientValidationError" || /DecimalError/i.test(err.message)) {
    return reply.status(400).send({
      error: {
        code: "VALIDATION_ERROR",
        message: "Invalid numeric or field value supplied.",
        details: {},
        request_id: requestId,
      },
    });
  }

  request.log.error({ err, requestId }, "Unhandled server exception");
  return reply.status(500).send({
    error: {
      code: "INTERNAL_SERVER_ERROR",
      message: "An unexpected internal error occurred.",
      details: {},
      request_id: requestId,
    },
  });
}
