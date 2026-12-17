import type { HealthCheck, Logger } from "@pricewatch/shared";
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { registerErrorHandling } from "./plugins/error-handler.js";
import { healthRoutes } from "./routes/health.js";

export interface AppDependencies {
  logger: Logger;
  checks: Record<string, HealthCheck>;
  version?: string;
}

/** Build the Fastify app. Dependencies are injected so tests can run without infrastructure. */
export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const app = Fastify({
    // pino Logger is structurally compatible; cast avoids a generic Logger type leaking into routes.
    loggerInstance: deps.logger as FastifyBaseLogger,
    genReqId: (req) => {
      const header = req.headers["x-request-id"];
      return typeof header === "string" && /^[\w-]{1,64}$/.test(header) ? header : randomUUID();
    },
    bodyLimit: 1024 * 1024,
    trustProxy: true,
  });

  app.addHook("onSend", async (request, reply) => {
    reply.header("x-request-id", request.id);
    reply.header("x-content-type-options", "nosniff");
  });

  registerErrorHandling(app);
  await app.register(healthRoutes, { checks: deps.checks, version: deps.version ?? "0.1.0" });

  return app;
}
