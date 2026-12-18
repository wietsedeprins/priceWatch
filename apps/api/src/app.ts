import rateLimit from "@fastify/rate-limit";
import type { PrismaClient } from "@pricewatch/database";
import { DEFAULT_PUSH_HOSTS } from "@pricewatch/notifications";
import { ForbiddenError, type HealthCheck, type Logger } from "@pricewatch/shared";
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { randomUUID } from "node:crypto";
import { registerAuthentication } from "./auth/authenticate.js";
import "./auth/context.js";
import { registerErrorHandling } from "./plugins/error-handler.js";
import { alertRoutes } from "./routes/alerts.js";
import { insightRoutes } from "./routes/insights.js";
import type { QueueStats } from "./services/insights.js";
import { authRoutes } from "./routes/auth.js";
import { healthRoutes } from "./routes/health.js";
import { productRoutes } from "./routes/products.js";
import { notificationRoutes, type PushOptions } from "./routes/notifications.js";
import { settingsRoutes } from "./routes/settings.js";
import type { CheckQueue } from "./services/checks.js";

export interface RateLimitOptions {
  /** Requests per minute per client IP for regular routes. */
  max: number;
  /** Login attempts per minute per client IP. */
  loginMax: number;
  /** Shared store so limits hold across API instances. Memory store when omitted. */
  redis?: Redis;
}

export interface AppDependencies {
  logger: Logger;
  checks: Record<string, HealthCheck>;
  version?: string;
  /** When omitted only the health endpoints are registered (unit tests). */
  prisma?: PrismaClient;
  sessionTtlHours?: number;
  /** false disables rate limiting (tests). */
  rateLimit?: RateLimitOptions | false;
  /** Price-check queue for manual checks; without it those endpoints answer 503. */
  checkQueue?: CheckQueue;
  /** Web Push: VAPID public key and allowed push service hosts. */
  push?: PushOptions;
  /**
   * CSRF protection: browser requests that change state must come from these origins
   * (exact match on the Origin header). Requests without an Origin header (CLI, MCP,
   * server-side calls from the web app) are not browser cross-site requests.
   */
  allowedOrigins?: string[];
  /** Job counts of the price-check queue for the system status page. */
  queueStats?: QueueStats;
  /**
   * Which direct peers may set X-Forwarded-For (proxy-addr syntax). Default: loopback and
   * private networks only (the web container / Docker network); a public peer can never
   * spoof its address to escape the per-IP rate limits.
   */
  trustProxy?: string | boolean;
}

export const DEFAULT_TRUST_PROXY = "loopback,linklocal,uniquelocal";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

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
    trustProxy: deps.trustProxy ?? DEFAULT_TRUST_PROXY,
  });

  app.decorateRequest("auth", null);

  app.addHook("onSend", async (request, reply) => {
    reply.header("x-request-id", request.id);
    reply.header("x-content-type-options", "nosniff");
    reply.header("cache-control", "no-store");
  });

  registerErrorHandling(app);

  const origins = deps.allowedOrigins;
  if (origins) {
    app.addHook("onRequest", async (request) => {
      if (SAFE_METHODS.has(request.method)) return;
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) {
        throw new ForbiddenError("Verzoek van een niet-toegestane oorsprong");
      }
      if (origin === undefined && request.headers["sec-fetch-site"] === "cross-site") {
        throw new ForbiddenError("Verzoek van een niet-toegestane oorsprong");
      }
    });
  }

  const limits = deps.rateLimit;
  if (limits) {
    await app.register(rateLimit, {
      global: true,
      max: limits.max,
      timeWindow: "1 minute",
      skipOnError: true,
      ...(limits.redis ? { redis: limits.redis, nameSpace: "pricewatch:ratelimit:" } : {}),
    });
  }

  await app.register(healthRoutes, { checks: deps.checks, version: deps.version ?? "0.1.0" });

  const prisma = deps.prisma;
  if (prisma) {
    // Everything registered in this context requires authentication unless marked public.
    await app.register(async (api) => {
      registerAuthentication(api, prisma);
      await api.register(authRoutes, {
        prisma,
        sessionTtlHours: deps.sessionTtlHours ?? 168,
        loginRateLimitMax: limits ? limits.loginMax : 1_000_000,
      });
      await api.register(productRoutes, {
        prisma,
        ...(deps.checkQueue ? { checkQueue: deps.checkQueue } : {}),
      });
      await api.register(alertRoutes, { prisma });
      await api.register(settingsRoutes, { prisma });
      await api.register(notificationRoutes, {
        prisma,
        push: deps.push ?? { vapidPublicKey: null, allowedHosts: DEFAULT_PUSH_HOSTS },
      });
      await api.register(insightRoutes, {
        prisma,
        checks: deps.checks,
        version: deps.version ?? "0.1.0",
        ...(deps.queueStats ? { queueStats: deps.queueStats } : {}),
      });
    });
  }

  return app;
}
