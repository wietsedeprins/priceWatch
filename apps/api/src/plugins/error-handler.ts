import { isAppError } from "@pricewatch/shared";
import type { FastifyError, FastifyInstance } from "fastify";
import { ZodError } from "zod";

export interface ErrorBody {
  error: { code: string; message: string; details?: unknown; requestId: string };
}

/**
 * Central error handling: known errors map to their status code, validation
 * errors to 400 and everything else to a generic 500 without internals.
 */
export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | Error, request, reply) => {
    const requestId = request.id;

    if (isAppError(err)) {
      if (err.statusCode >= 500) request.log.error({ err }, "Application error");
      const body: ErrorBody = {
        error: { code: err.code, message: err.message, details: err.details, requestId },
      };
      return reply.status(err.statusCode).send(body);
    }

    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: "VALIDATION_ERROR",
          message: "Ongeldige invoer",
          details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
          requestId,
        },
      } satisfies ErrorBody);
    }

    const statusCode =
      "statusCode" in err && typeof err.statusCode === "number" ? err.statusCode : 500;
    if (statusCode < 500) {
      // Fastify-native client errors (malformed JSON, payload too large, ...).
      return reply.status(statusCode).send({
        error: { code: "BAD_REQUEST", message: err.message, requestId },
      } satisfies ErrorBody);
    }

    request.log.error({ err }, "Unhandled error");
    return reply.status(500).send({
      error: { code: "INTERNAL_ERROR", message: "Interne serverfout", requestId },
    } satisfies ErrorBody);
  });

  app.setNotFoundHandler((request, reply) => {
    return reply.status(404).send({
      error: { code: "NOT_FOUND", message: "Route niet gevonden", requestId: request.id },
    } satisfies ErrorBody);
  });
}
