import { checkDatabase, createPrismaClient } from "@pricewatch/database";
import { checkRedis, createLogger, createRedisConnection, onShutdown } from "@pricewatch/shared";
import { buildApp } from "./app.js";
import { loadApiEnv } from "./env.js";

const env = loadApiEnv();
const logger = createLogger({ service: "api", level: env.LOG_LEVEL, pretty: env.LOG_PRETTY });

const prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL });
const redis = createRedisConnection(env.REDIS_URL);
redis.on("error", (err) => logger.warn({ err: err.message }, "Redis connection error"));

const app = await buildApp({
  logger,
  checks: {
    database: () => checkDatabase(prisma),
    redis: () => checkRedis(redis),
  },
});

onShutdown(logger, async () => {
  await app.close();
  await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
});

try {
  await app.listen({ host: env.API_HOST, port: env.API_PORT });
} catch (err) {
  logger.fatal({ err }, "Failed to start API");
  process.exit(1);
}
