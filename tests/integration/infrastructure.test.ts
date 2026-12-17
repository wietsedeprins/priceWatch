import { checkDatabase, createPrismaClient } from "@pricewatch/database";
import { checkRedis, createRedisConnection } from "@pricewatch/shared";
import { Queue, QueueEvents, Worker } from "bullmq";
import { pino } from "pino";
import { afterAll, describe, expect, it } from "vitest";
import { buildApp } from "../../apps/api/src/app.js";
import { DATABASE_URL, REDIS_URL } from "./setup.js";

const prisma = createPrismaClient({ databaseUrl: DATABASE_URL, poolMax: 2 });
const redis = createRedisConnection(REDIS_URL);

afterAll(async () => {
  await prisma.$disconnect();
  await redis.quit();
});

describe("PostgreSQL", () => {
  it("is reachable", async () => {
    expect(await checkDatabase(prisma)).toBe(true);
  });

  it("has the migrations applied (system_settings round trip)", async () => {
    const key = `integration-test-${Date.now()}`;
    await prisma.systemSetting.create({ data: { key, value: { ok: true } } });
    const row = await prisma.systemSetting.findUnique({ where: { key } });
    expect(row?.value).toEqual({ ok: true });
    await prisma.systemSetting.delete({ where: { key } });
  });

  it("reports unreachable databases as down", async () => {
    const bad = createPrismaClient({
      databaseUrl: "postgresql://nobody:wrong@127.0.0.1:1/none",
      poolMax: 1,
    });
    expect(await checkDatabase(bad)).toBe(false);
    await bad.$disconnect();
  });
});

describe("Redis + BullMQ", () => {
  it("is reachable", async () => {
    expect(await checkRedis(redis)).toBe(true);
  });

  it("processes a job end-to-end", async () => {
    const queueName = `integration-${Date.now()}`;
    const connection = createRedisConnection(REDIS_URL);
    const queue = new Queue(queueName, { connection });
    const events = new QueueEvents(queueName, { connection: createRedisConnection(REDIS_URL) });
    const worker = new Worker(queueName, async (job) => ({ echo: job.data.value }), {
      connection: createRedisConnection(REDIS_URL),
    });
    try {
      await events.waitUntilReady();
      const job = await queue.add("echo", { value: 42 });
      const result = await job.waitUntilFinished(events, 10_000);
      expect(result).toEqual({ echo: 42 });
    } finally {
      await worker.close();
      await events.close();
      await queue.obliterate({ force: true });
      await queue.close();
      await connection.quit();
    }
  });
});

describe("API health with real dependencies", () => {
  it("returns 200 with database and redis up", async () => {
    const app = await buildApp({
      logger: pino({ level: "silent" }),
      checks: { database: () => checkDatabase(prisma), redis: () => checkRedis(redis) },
    });
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json().checks).toEqual({ database: "up", redis: "up" });
    await app.close();
  });
});
