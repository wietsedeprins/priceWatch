import { createServer, type Server } from "node:http";

export type HealthCheck = () => Promise<boolean>;

export interface HealthReport {
  status: "ok" | "degraded";
  service: string;
  uptimeSeconds: number;
  checks: Record<string, "up" | "down">;
}

export async function runHealthChecks(
  service: string,
  checks: Record<string, HealthCheck>,
): Promise<HealthReport> {
  const entries = await Promise.all(
    Object.entries(checks).map(async ([name, check]) => {
      const ok = await check().catch(() => false);
      return [name, ok ? "up" : "down"] as const;
    }),
  );
  const result = Object.fromEntries(entries) as Record<string, "up" | "down">;
  return {
    status: Object.values(result).every((v) => v === "up") ? "ok" : "degraded",
    service,
    uptimeSeconds: Math.round(process.uptime()),
    checks: result,
  };
}

/**
 * Minimal internal HTTP health server for workers (not exposed publicly).
 * GET /health/live -> 200 when the process runs.
 * GET /health      -> 200 when all checks pass, 503 otherwise.
 */
export function startHealthServer(opts: {
  service: string;
  port: number;
  host?: string;
  checks: Record<string, HealthCheck>;
}): Server {
  const server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method !== "GET") return send(405, { error: "Method not allowed" });
    if (req.url === "/health/live") return send(200, { status: "ok", service: opts.service });
    if (req.url === "/health") {
      runHealthChecks(opts.service, opts.checks).then(
        (report) => send(report.status === "ok" ? 200 : 503, report),
        () => send(503, { status: "degraded", service: opts.service }),
      );
      return;
    }
    send(404, { error: "Not found" });
  });
  server.listen(opts.port, opts.host ?? "0.0.0.0");
  return server;
}
