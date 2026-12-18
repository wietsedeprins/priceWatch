import { checkDatabase, createPrismaClient } from "@pricewatch/database";
import {
  checkRedis,
  createLogger,
  createRedisConnection,
  onShutdown,
  QUEUE_NAMES,
} from "@pricewatch/shared";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { buildApp } from "./app.js";
import { loadApiEnv } from "./env.js";

const env = loadApiEnv();
const logger = createLogger({ service: "api", level: env.LOG_LEVEL, pretty: env.LOG_PRETTY });

const prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL });
const redis = createRedisConnection(env.REDIS_URL);
redis.on("error", (err) => logger.warn({ err: err.message }, "Redis connection error"));
// Separate fail-fast connection for rate limiting: when Redis is down, requests are
// not blocked (the limiter fails open via skipOnError) instead of hanging.
const rateLimitRedis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: 1,
  connectTimeout: 1000,
  enableOfflineQueue: false,
});
rateLimitRedis.on("error", () => {});

// Manual checks ("Controleer nu") are queued for the worker; the API never runs them itself.
const checkQueue = new Queue(QUEUE_NAMES.priceCheck, { connection: redis });

const app = await buildApp({
  logger,
  prisma,
  checkQueue,
  queueStats: () =>
    checkQueue.getJobCounts("waiting", "active", "delayed", "failed", "completed", "prioritized"),
  push: { vapidPublicKey: env.VAPID_PUBLIC_KEY ?? null, allowedHosts: env.PUSH_ENDPOINT_HOSTS },
  allowedOrigins: [new URL(env.APP_URL).origin, ...env.API_ALLOWED_ORIGINS],
  sessionTtlHours: env.SESSION_TTL_HOURS,
  trustProxy: env.API_TRUST_PROXY,
  rateLimit: { max: env.RATE_LIMIT_MAX, loginMax: env.RATE_LIMIT_LOGIN_MAX, redis: rateLimitRedis },
  checks: {
    database: () => checkDatabase(prisma),
    redis: () => checkRedis(redis),
  },
});

onShutdown(logger, async () => {
  await app.close();
  await checkQueue.close();
  await Promise.allSettled([prisma.$disconnect(), redis.quit(), rateLimitRedis.quit()]);
});

try {
  await app.listen({ host: env.API_HOST, port: env.API_PORT });
} catch (err) {
  logger.fatal({ err }, "Failed to start API");
  process.exit(1);
}
