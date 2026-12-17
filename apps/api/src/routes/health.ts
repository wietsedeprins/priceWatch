import { runHealthChecks, type HealthCheck } from "@pricewatch/shared";
import type { FastifyInstance } from "fastify";

export interface HealthRouteOptions {
  checks: Record<string, HealthCheck>;
  version: string;
}

export async function healthRoutes(app: FastifyInstance, opts: HealthRouteOptions): Promise<void> {
  // Liveness: the process is running (used by Docker healthchecks).
  app.get("/api/health/live", async () => ({ status: "ok" }));

  // Readiness: dependencies reachable. 503 when degraded.
  app.get("/api/health", async (_request, reply) => {
    const report = await runHealthChecks("api", opts.checks);
    return reply
      .status(report.status === "ok" ? 200 : 503)
      .send({ ...report, version: opts.version, timestamp: new Date().toISOString() });
  });
}
