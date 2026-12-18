import { checkDatabase, createPrismaClient } from "@pricewatch/database";
import {
  checkRedis,
  createLogger,
  createRedisConnection,
  onShutdown,
  QUEUE_NAMES,
  startHealthServer,
} from "@pricewatch/shared";
import {
  SmtpEmailSender,
  smtpConfigFromEnv,
  vapidConfigFromEnv,
  WebPushSender,
} from "@pricewatch/notifications";
import { Worker } from "bullmq";
import { deliverOutboxEvent } from "./deliver.js";
import { loadWorkerEnv } from "./env.js";
import { createNotificationProcessor } from "./processor.js";

const env = loadWorkerEnv();
const logger = createLogger({
  service: "notification-worker",
  level: env.LOG_LEVEL,
  pretty: env.LOG_PRETTY,
});

const prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL, poolMax: 5 });
const connection = createRedisConnection(env.REDIS_URL);
connection.on("error", (err) => logger.warn({ err: err.message }, "Redis connection error"));

const smtp = smtpConfigFromEnv(env);
const email = smtp ? new SmtpEmailSender(smtp) : null;
const vapid = vapidConfigFromEnv(env);
const push = vapid ? new WebPushSender(vapid, env.PUSH_ENDPOINT_HOSTS) : null;
// Configuration status only; never log credentials or the VAPID private key.
logger.info(
  { email: smtp ? { host: smtp.host, port: smtp.port } : "not configured", push: Boolean(vapid) },
  "Notification channels",
);

const processor = createNotificationProcessor(logger, {
  deliver: (outboxEventId, opts) =>
    deliverOutboxEvent({ prisma, logger, email, push, appUrl: env.APP_URL }, outboxEventId, opts),
});

const worker = new Worker(QUEUE_NAMES.notifications, processor, {
  connection,
  concurrency: env.WORKER_CONCURRENCY,
  lockDuration: 2 * 60_000,
  maxStalledCount: 2,
});
worker.on("failed", (job, err) =>
  logger.error({ jobId: job?.id, attemptsMade: job?.attemptsMade, err: err.message }, "Job failed"),
);
worker.on("error", (err) => logger.error({ err }, "Worker error"));

const health = startHealthServer({
  service: "notification-worker",
  port: env.NOTIFICATION_WORKER_HEALTH_PORT,
  checks: {
    database: () => checkDatabase(prisma),
    redis: () => checkRedis(connection),
  },
});

logger.info(
  { queue: QUEUE_NAMES.notifications, healthPort: env.NOTIFICATION_WORKER_HEALTH_PORT },
  "Worker started",
);

onShutdown(logger, async () => {
  await worker.close();
  email?.close();
  await new Promise<void>((resolve) => health.close(() => resolve()));
  await Promise.allSettled([prisma.$disconnect(), connection.quit()]);
});
