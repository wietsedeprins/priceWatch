import { createDiscovery } from "@pricewatch/discovery";
import { checkDatabase, createPrismaClient } from "@pricewatch/database";
import {
  checkRedis,
  createLogger,
  createRedisConnection,
  onShutdown,
  PRICE_CHECK_JOBS,
  QUEUE_NAMES,
  startHealthServer,
} from "@pricewatch/shared";
import { Queue, Worker } from "bullmq";
import {
  loadFeedSources,
  loadShippingProfiles,
  runDiscoveryForTrackedProduct,
} from "./discovery/run-discovery.js";
import { loadWorkerEnv, retentionPolicy } from "./env.js";
import { runRetention } from "./maintenance/retention.js";
import { markCheckFailed, queueDailyReport, runPriceCheck } from "./price-check/check.js";
import { reconcileOutbox, startOutboxRelay } from "./price-check/outbox.js";
import {
  enqueueDailyChecks,
  ensureMaintenanceSchedulers,
  syncDailySchedulers,
} from "./price-check/schedule.js";
import { createPriceCheckProcessor } from "./processor.js";

const env = loadWorkerEnv();
const logger = createLogger({ service: "worker", level: env.LOG_LEVEL, pretty: env.LOG_PRETTY });

const prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL, poolMax: 5 });
const connection = createRedisConnection(env.REDIS_URL);
connection.on("error", (err) => logger.warn({ err: err.message }, "Redis connection error"));

logger.info(
  { searchProvider: env.SEARCH_PROVIDER, playwright: env.DISCOVERY_PLAYWRIGHT_ENABLED },
  "Discovery configuration",
);

/** Discovery is configured per job so feed/shipping changes in the database apply immediately. */
async function discover(params: {
  trackedProductId: string;
  jobKey: string;
  priceCheckId: string;
}) {
  const runtime = createDiscovery({
    env,
    redis: connection,
    feeds: await loadFeedSources(prisma, logger),
    shippingProfiles: await loadShippingProfiles(prisma, logger),
    logger,
  });
  try {
    return await runDiscoveryForTrackedProduct({
      prisma,
      discovery: runtime.service,
      logger,
      ...params,
    });
  } finally {
    await runtime.close();
  }
}

const priceCheckQueue = new Queue(QUEUE_NAMES.priceCheck, { connection });
const notificationQueue = new Queue(QUEUE_NAMES.notifications, { connection });

const processor = createPriceCheckProcessor(logger, {
  runCheck: (params) => runPriceCheck({ prisma, logger, discover }, params),
  enqueueDailyChecks: (userId, scheduledAt) =>
    enqueueDailyChecks(prisma, priceCheckQueue, logger, { userId, scheduledAt }),
  syncSchedulers: () => syncDailySchedulers(prisma, priceCheckQueue, logger),
  queueDailyReport: (userId, checkDate) => queueDailyReport(prisma, { userId, checkDate }),
  retention: () => runRetention(prisma, logger, retentionPolicy(env)),
  reconcileOutbox: () => reconcileOutbox(prisma, notificationQueue, logger),
  lock: { redis: connection, ttlMs: env.PRICE_CHECK_LOCK_TTL_MS },
});

const worker = new Worker(QUEUE_NAMES.priceCheck, processor, {
  connection,
  concurrency: env.WORKER_CONCURRENCY,
  // Worker recovery: a job whose worker died (no lock renewal) is detected as stalled and
  // moved back to waiting; it is retried with the same job id (idempotent).
  lockDuration: 5 * 60_000,
  stalledInterval: 30_000,
  maxStalledCount: 2,
});
worker.on("failed", (job, err) => {
  logger.error(
    { jobId: job?.id, name: job?.name, attemptsMade: job?.attemptsMade, err },
    "Job failed",
  );
  const finalAttempt = job && job.attemptsMade >= (job.opts.attempts ?? 1);
  const trackedProductId = (job?.data as { trackedProductId?: unknown } | undefined)
    ?.trackedProductId;
  if (
    finalAttempt &&
    job.name === PRICE_CHECK_JOBS.checkProduct &&
    job.id &&
    typeof trackedProductId === "string"
  ) {
    markCheckFailed(prisma, { checkKey: job.id, trackedProductId, message: err.message }).catch(
      (e) => logger.error({ err: e, jobId: job.id }, "Could not mark price check as failed"),
    );
  }
});
worker.on("stalled", (jobId) => logger.warn({ jobId }, "Job stalled; it will be retried"));
worker.on("error", (err) => logger.error({ err }, "Worker error"));

// Job Schedulers: the daily check per user (07:00 Europe/Brussels by default) and the
// maintenance jobs (scheduler sync, retention, outbox recovery). The maintenance schedulers
// are re-checked every few minutes so they come back after Redis lost its data.
try {
  await ensureMaintenanceSchedulers(priceCheckQueue, logger);
  await syncDailySchedulers(prisma, priceCheckQueue, logger);
} catch (err) {
  logger.error({ err }, "Initial scheduler sync failed; it is retried");
}
const schedulerWatch = setInterval(() => {
  ensureMaintenanceSchedulers(priceCheckQueue, logger).catch((err: unknown) =>
    logger.warn({ err }, "Maintenance scheduler check failed"),
  );
}, 5 * 60_000);
schedulerWatch.unref();

const stopOutboxRelay = startOutboxRelay(prisma, notificationQueue, logger);

const health = startHealthServer({
  service: "worker",
  port: env.WORKER_HEALTH_PORT,
  checks: {
    database: () => checkDatabase(prisma),
    redis: () => checkRedis(connection),
  },
});

logger.info(
  { queue: QUEUE_NAMES.priceCheck, healthPort: env.WORKER_HEALTH_PORT },
  "Worker started",
);

onShutdown(logger, async () => {
  clearInterval(schedulerWatch);
  await worker.close();
  await stopOutboxRelay();
  await Promise.allSettled([priceCheckQueue.close(), notificationQueue.close()]);
  await new Promise<void>((resolve) => health.close(() => resolve()));
  await Promise.allSettled([prisma.$disconnect(), connection.quit()]);
});
