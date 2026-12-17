import { checkDatabase, createPrismaClient } from "@pricewatch/database";
import {
  checkRedis,
  createLogger,
  createRedisConnection,
  onShutdown,
  QUEUE_NAMES,
  startHealthServer,
} from "@pricewatch/shared";
import { Worker } from "bullmq";
import { loadWorkerEnv } from "./env.js";
import { createPriceCheckProcessor } from "./processor.js";

const env = loadWorkerEnv();
const logger = createLogger({ service: "worker", level: env.LOG_LEVEL, pretty: env.LOG_PRETTY });

const prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL, poolMax: 5 });
const connection = createRedisConnection(env.REDIS_URL);
connection.on("error", (err) => logger.warn({ err: err.message }, "Redis connection error"));

const worker = new Worker(QUEUE_NAMES.priceCheck, createPriceCheckProcessor(logger), {
  connection,
  concurrency: env.WORKER_CONCURRENCY,
});
worker.on("failed", (job, err) => logger.error({ jobId: job?.id, err }, "Job failed"));
worker.on("error", (err) => logger.error({ err }, "Worker error"));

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
  await worker.close();
  await new Promise<void>((resolve) => health.close(() => resolve()));
  await Promise.allSettled([prisma.$disconnect(), connection.quit()]);
});
