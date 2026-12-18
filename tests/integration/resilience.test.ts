/**
 * Sprint 6 resilience: worker restart, queue recovery, outbox recovery, notification retries,
 * provider outage, database outage, invalid retailer responses and data retention.
 * Real PostgreSQL + Redis/BullMQ; never the network (fake fetch, mock SMTP).
 */
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { createDiscovery, discoveryEnvSchema } from "@pricewatch/discovery";
import { createPrismaClient } from "@pricewatch/database";
import { SmtpEmailSender } from "@pricewatch/notifications";
import {
  createLogger,
  dailySchedulerId,
  OUTBOX_EVENTS,
  PRICE_CHECK_JOBS,
  QUEUE_NAMES,
} from "@pricewatch/shared";
import { Queue, QueueEvents, Worker } from "bullmq";
import { Redis } from "ioredis";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../apps/api/src/app.js";
import { deliverOutboxEvent } from "../../apps/notification-worker/src/deliver.js";
import { runDiscoveryForTrackedProduct } from "../../apps/worker/src/discovery/run-discovery.js";
import { runRetention } from "../../apps/worker/src/maintenance/retention.js";
import { runPriceCheck } from "../../apps/worker/src/price-check/check.js";
import {
  notificationJobId,
  reconcileOutbox,
  relayOutbox,
} from "../../apps/worker/src/price-check/outbox.js";
import {
  ensureMaintenanceSchedulers,
  syncDailySchedulers,
} from "../../apps/worker/src/price-check/schedule.js";
import { createPriceCheckProcessor } from "../../apps/worker/src/processor.js";
import { makeUser, prisma, resetDatabase, type TestUser } from "./helpers.js";
import { REDIS_URL } from "./setup.js";

const logger = createLogger({ service: "test", level: "silent" });
const EAN = "8712345678906";
const HOUR = 3600_000;
const DAY = 24 * HOUR;

let user: TestUser;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });

beforeEach(async () => {
  await resetDatabase();
  user = await makeUser();
});
afterAll(async () => {
  await redis.quit();
  await prisma.$disconnect();
});

/** A queue in its own Redis key space, removed afterwards. */
async function withQueue<T>(name: string, fn: (queue: Queue, prefix: string) => Promise<T>) {
  const prefix = `pwtest-${randomUUID().slice(0, 8)}`;
  const queue = new Queue(name, { connection: redis, prefix });
  try {
    return await fn(queue, prefix);
  } finally {
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    const keys = await redis.keys(`${prefix}:*`);
    if (keys.length) await redis.del(...keys);
  }
}

async function trackedProduct(countries: ("BE" | "NL" | "DE" | "FR")[] = ["BE"]) {
  const product = await prisma.product.create({
    data: {
      name: "Sony WH-1000XM5",
      brand: "Sony",
      model: "WH-1000XM5",
      identifiers: { create: [{ type: "EAN", value: EAN }] },
    },
  });
  const tracked = await prisma.trackedProduct.create({
    data: { userId: user.id, productId: product.id, countries },
  });
  return { product, tracked };
}

// ---------------------------------------------------------------- worker restart

describe("worker restart", () => {
  it("takes over a check from a crashed worker (stalled job) and finishes it once", async () => {
    const { tracked } = await trackedProduct();
    const calls: string[] = [];
    let release: () => void = () => {};
    await withQueue(QUEUE_NAMES.priceCheck, async (queue, prefix) => {
      const processor = (name: string) =>
        createPriceCheckProcessor(logger, {
          runCheck: async ({ checkKey }) => {
            calls.push(name);
            if (name === "crashed") {
              // Hangs like a worker process that died mid-check: no lock renewals any more.
              await new Promise<void>((resolve) => (release = resolve));
            }
            return { status: "skipped", reason: `done by ${name} (${checkKey})` };
          },
          enqueueDailyChecks: async () => ({ checkDate: null, enqueued: 0 }),
          syncSchedulers: async () => ({ upserted: 0, unchanged: 0, removed: 0 }),
          lock: { redis, ttlMs: 60_000 },
        });
      const opts = { connection: redis, prefix, lockDuration: 1000, stalledInterval: 500 };
      const crashed = new Worker(QUEUE_NAMES.priceCheck, processor("crashed"), {
        ...opts,
        skipLockRenewal: true,
      });
      const events = new QueueEvents(QUEUE_NAMES.priceCheck, {
        connection: redis.duplicate(),
        prefix,
      });
      await events.waitUntilReady();
      const job = await queue.add(
        PRICE_CHECK_JOBS.checkProduct,
        { trigger: "manual", trackedProductId: tracked.id },
        { jobId: `manual_${tracked.id}_1`, attempts: 3 },
      );
      while (calls.length === 0) await new Promise((r) => setTimeout(r, 50));
      // The crashed worker stops taking work; its job stays "active" with an expiring lock.
      void crashed.close(true);
      const restarted = new Worker(QUEUE_NAMES.priceCheck, processor("restarted"), opts);
      try {
        const result = await job.waitUntilFinished(events, 15_000);
        expect(result).toMatchObject({
          status: "skipped",
          reason: expect.stringContaining("restarted"),
        });
        expect(calls).toEqual(["crashed", "restarted"]);
        // The per-product lock was taken over by the same job id and released afterwards.
        expect(await redis.get(`pricewatch:lock:price-check:${tracked.id}`)).toBeNull();
      } finally {
        release();
        await restarted.close();
        await events.close();
      }
    });
  });
});

// ---------------------------------------------------------------- queue / outbox recovery

async function outboxEvent(processedAgoMs: number | null) {
  return prisma.outboxEvent.create({
    data: {
      eventType: OUTBOX_EVENTS.test,
      aggregateId: user.id,
      payload: { userId: user.id },
      processedAt: processedAgoMs === null ? null : new Date(Date.now() - processedAgoMs),
    },
  });
}

describe("queue and outbox recovery", () => {
  it("keeps outbox events while Redis is unreachable and relays them once it is back", async () => {
    const event = await outboxEvent(null);
    const down = {
      add: async () => {
        throw new Error("connect ECONNREFUSED 127.0.0.1:6379");
      },
    };
    expect(await relayOutbox(prisma, down, logger)).toEqual({ relayed: 0, failed: 1 });
    const pending = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(pending).toMatchObject({ processedAt: null, attempts: 1 });
    expect(pending.lastError).toMatch(/ECONNREFUSED/);

    await withQueue(QUEUE_NAMES.notifications, async (queue) => {
      expect(await relayOutbox(prisma, queue, logger)).toEqual({ relayed: 1, failed: 0 });
      expect(await queue.getJob(notificationJobId(event.id))).toBeDefined();
      const done = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
      expect(done.processedAt).not.toBeNull();
      expect(done.lastError).toBeNull();
    });
  });

  it("re-queues notification jobs lost from Redis, once, and leaves recent or old events alone", async () => {
    const lost = await outboxEvent(HOUR);
    const tooRecent = await outboxEvent(60_000);
    const tooOld = await outboxEvent(8 * DAY);
    const unprocessed = await outboxEvent(null);
    await withQueue(QUEUE_NAMES.notifications, async (queue) => {
      expect(await reconcileOutbox(prisma, queue, logger)).toEqual({ checked: 1, requeued: 1 });
      const job = await queue.getJob(notificationJobId(lost.id));
      expect(job?.data).toEqual({ outboxEventId: lost.id });
      expect(job?.opts.attempts).toBe(5);
      for (const e of [tooRecent, tooOld, unprocessed]) {
        expect(await queue.getJob(notificationJobId(e.id))).toBeUndefined();
      }
      // The job exists now: a second run changes nothing.
      expect(await reconcileOutbox(prisma, queue, logger)).toEqual({ checked: 1, requeued: 0 });
    });
  });

  it("restores the maintenance and daily schedulers after Redis lost its data", async () => {
    await trackedProduct();
    await withQueue(QUEUE_NAMES.priceCheck, async (queue, prefix) => {
      expect(await ensureMaintenanceSchedulers(queue)).toEqual({ created: 3 });
      expect(await ensureMaintenanceSchedulers(queue)).toEqual({ created: 0 });
      await syncDailySchedulers(prisma, queue, logger);
      expect(await queue.getJobScheduler(dailySchedulerId(user.id))).toBeDefined();

      // Redis volume lost (or restored from an old snapshot without these keys).
      const keys = await redis.keys(`${prefix}:*`);
      await redis.del(...keys);
      expect(await queue.getJobSchedulers()).toHaveLength(0);

      // What the worker does on its periodic check and the sync job that follows.
      expect(await ensureMaintenanceSchedulers(queue)).toEqual({ created: 3 });
      expect(await syncDailySchedulers(prisma, queue, logger)).toMatchObject({ upserted: 1 });
      const ids = (await queue.getJobSchedulers()).map((s) => s.key).sort();
      expect(ids).toEqual(
        [dailySchedulerId(user.id), "reconcile-outbox", "retention", "sync-schedulers"].sort(),
      );
      const retention = await queue.getJobScheduler("retention");
      expect(retention).toMatchObject({ pattern: "30 3 * * *", tz: "Europe/Brussels" });
    });
  });
});

// ---------------------------------------------------------------- notification retries

describe("notification retries", () => {
  it("retries while the SMTP server is down and sends exactly once when it is back", async () => {
    const received: string[] = [];
    const smtp = new SMTPServer({
      authOptional: true,
      disabledCommands: ["STARTTLS"],
      logger: false,
      onData(stream, session, cb) {
        stream.resume();
        stream.on("end", () => {
          received.push(session.envelope.rcptTo.map((r) => r.address).join(","));
          cb();
        });
      },
    });
    await new Promise<void>((resolve) => smtp.listen(0, "127.0.0.1", resolve));
    const port = (smtp.server.address() as AddressInfo).port;
    // A port nobody listens on: connection refused, like an SMTP outage.
    const probe = new SMTPServer({ logger: false });
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const downPort = (probe.server.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const sender = (p: number) =>
      new SmtpEmailSender({
        host: "127.0.0.1",
        port: p,
        secure: false,
        insecure: true,
        from: "PriceWatch <alerts@pricewatch.example.be>",
      });
    const deps = (p: number) => ({
      prisma,
      logger,
      email: sender(p),
      push: null,
      appUrl: "https://pricewatch.example.be",
    });
    try {
      // makeUser created the account e-mail as the default channel.
      expect(await prisma.notificationChannel.count({ where: { userId: user.id } })).toBe(1);
      const event = await outboxEvent(null);
      await expect(
        deliverOutboxEvent(deps(downPort), event.id, { finalAttempt: false }),
      ).rejects.toThrow(/retrying/);
      const failed = await prisma.notificationLog.findFirstOrThrow();
      expect(failed.status).not.toBe("SENT");
      expect(failed.attempts).toBe(1);

      const ok = await deliverOutboxEvent(deps(port), event.id, { finalAttempt: false });
      expect(ok).toMatchObject({ sent: 1, failedRetryable: 0 });
      // A third run (duplicate job) sends nothing again.
      const again = await deliverOutboxEvent(deps(port), event.id, { finalAttempt: false });
      expect(again).toMatchObject({ sent: 0, alreadySent: 1 });
      expect(received).toEqual([user.email]);
      const sent = await prisma.notificationLog.findFirstOrThrow();
      expect(sent).toMatchObject({ status: "SENT", attempts: 2 });
    } finally {
      await new Promise<void>((resolve) => smtp.close(() => resolve()));
    }
  });
});

// ---------------------------------------------------------------- database outage

describe("database outage", () => {
  const down = createPrismaClient({
    databaseUrl: "postgresql://pricewatch:secret-db-password@127.0.0.1:1/pricewatch",
    poolMax: 1,
  });
  afterAll(() => down.$disconnect());

  it("answers 503 without connection details and reports health as degraded", async () => {
    const app = await buildApp({
      logger,
      prisma: down,
      rateLimit: false,
      checks: { database: async () => false, redis: async () => true },
    });
    try {
      const res = await app.inject({
        method: "GET",
        url: "/api/products",
        headers: user.headers,
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().error.code).toBe("SERVICE_UNAVAILABLE");
      expect(res.body).not.toMatch(/127\.0\.0\.1|secret-db-password|5432|:1\b/);
      const health = await app.inject({ method: "GET", url: "/api/health" });
      expect(health.statusCode).toBe(503);
      expect(health.json().checks.database).toBe("down");
    } finally {
      await app.close();
    }
  });

  it("lets a price check fail retryably and completes it after the database is back", async () => {
    const { tracked } = await trackedProduct();
    const discover = async ({ trackedProductId }: { trackedProductId: string }) => ({
      trackedProductId,
      status: "COMPLETED" as const,
      offersAccepted: 0,
      offersVerified: 0,
      persisted: {} as never,
    });
    const processorWith = (db: typeof prisma) =>
      createPriceCheckProcessor(logger, {
        runCheck: (params) => runPriceCheck({ prisma: db, logger, discover }, params),
        enqueueDailyChecks: async () => ({ checkDate: null, enqueued: 0 }),
        syncSchedulers: async () => ({ upserted: 0, unchanged: 0, removed: 0 }),
      });
    const job = {
      id: `manual_${tracked.id}_2`,
      name: PRICE_CHECK_JOBS.checkProduct,
      data: { trigger: "manual", trackedProductId: tracked.id },
    };
    const err = await processorWith(down)(job).catch((e: unknown) => e as Error);
    // Not an UnrecoverableError: BullMQ retries the job with backoff.
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).name).not.toBe("UnrecoverableError");
    expect(await prisma.priceCheck.count()).toBe(0);

    const result = await processorWith(prisma)(job);
    expect(result.status).toBe("completed");
    expect(await prisma.priceCheck.count({ where: { checkKey: job.id } })).toBe(1);
  });
});

// ---------------------------------------------------------------- discovery failures

const PUBLIC_IP = async () => ["93.184.216.34"];

function productPage(offers: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const jsonld = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: "Sony WH-1000XM5 Zwart",
    brand: { "@type": "Brand", name: "Sony" },
    gtin13: EAN,
    model: "WH-1000XM5",
    offers: { "@type": "Offer", availability: "https://schema.org/InStock", ...offers },
    ...extra,
  };
  return `<html><head><script type="application/ld+json">${JSON.stringify(jsonld)}</script></head><body>Sony</body></html>`;
}

const html = (body: string, status = 200, type = "text/html; charset=utf-8") =>
  new Response(body, { status, headers: { "content-type": type } });

function discoveryWith(
  fetchImpl: (url: URL) => Response | Promise<Response>,
  env: Record<string, string> = {},
) {
  return createDiscovery({
    env: discoveryEnvSchema.parse({
      DISCOVERY_DOMAIN_INTERVAL_MS: "1000",
      DISCOVERY_PROVIDER_TIMEOUT_MS: "20000",
      DISCOVERY_HTTP_TIMEOUT_MS: "2000",
      DISCOVERY_MAX_PAGE_BYTES: "20000",
      ...env,
    }),
    fetchImpl: async (input) => {
      const url = new URL(input);
      if (url.pathname === "/robots.txt") return new Response("", { status: 404 });
      return fetchImpl(url);
    },
    resolveHost: PUBLIC_IP,
  });
}

async function knownOffers(productId: string, urls: string[]) {
  for (const [i, url] of urls.entries()) {
    const retailer = await prisma.retailer.create({
      data: { name: `Shop ${i}`, country: "BE", baseUrl: new URL(url).origin },
    });
    await prisma.productOffer.create({
      data: {
        productId,
        retailerId: retailer.id,
        productUrl: url,
        productPrice: "300.00",
        shippingCost: "0.00",
        totalPrice: "300.00",
        country: "BE",
      },
    });
  }
}

describe("invalid retailer responses", () => {
  it("stores only the valid page and never invents prices from broken ones", async () => {
    const { product, tracked } = await trackedProduct();
    const pages: Record<string, () => Response> = {
      "negative-shop.be": () => html(productPage({ price: "-5.00", priceCurrency: "EUR" })),
      "brokenjson-shop.be": () =>
        html('<script type="application/ld+json">{"@type":"Product","name":"Sony</script>'),
      "binary-shop.be": () => html("\u0000\u0001PK\u0003\u0004", 200, "application/octet-stream"),
      "error-shop.be": () => html("<h1>Internal Server Error</h1>", 500),
      "dollar-shop.be": () => html(productPage({ price: "279.00", priceCurrency: "USD" })),
      "huge-shop.be": () => html(`<html>${"x".repeat(50_000)}</html>`),
      "captcha-shop.be": () =>
        html('<html><body><div class="g-recaptcha"></div>Are you a robot?</body></html>'),
      "noprice-shop.be": () => html(productPage({ priceCurrency: "EUR" })),
      "ok-shop.be": () => html(productPage({ price: "289.00", priceCurrency: "EUR" })),
    };
    await knownOffers(
      product.id,
      Object.keys(pages).map((host) => `https://${host}/p/sony-wh1000xm5`),
    );
    const runtime = discoveryWith((url) => pages[url.hostname]!());
    try {
      const result = await runDiscoveryForTrackedProduct({
        prisma,
        discovery: runtime.service,
        logger,
        trackedProductId: tracked.id,
        jobKey: "invalid-responses",
      });
      expect(result).not.toBeNull();
      expect(["COMPLETED", "PARTIAL"]).toContain(result!.status);
    } finally {
      await runtime.close();
    }
    const observations = await prisma.priceObservation.findMany({
      include: { offer: { select: { productUrl: true } } },
    });
    expect(observations.map((o) => new URL(o.offer.productUrl).hostname)).toEqual(["ok-shop.be"]);
    expect(observations[0]!.productPrice.toFixed(2)).toBe("289.00");
    // Shipping to Belgium is not on the page: unknown, never 0.
    expect(observations[0]!.shippingCost).toBeNull();
    expect(observations[0]!.alertEligible).toBe(false);
    // Earlier stored prices of the broken pages are left untouched.
    const untouched = await prisma.productOffer.findMany({
      where: { productUrl: { not: { contains: "ok-shop.be" } } },
    });
    expect(untouched).toHaveLength(8);
    for (const offer of untouched) expect(offer.totalPrice.toFixed(2)).toBe("300.00");
  }, 60_000);
});

describe("provider outage", () => {
  it("still re-checks known pages when the search API is down (PARTIAL, nothing invented)", async () => {
    const { product, tracked } = await trackedProduct();
    await knownOffers(product.id, ["https://ok-shop.be/p/sony"]);
    let searchCalls = 0;
    const runtime = discoveryWith(
      (url) => {
        if (url.hostname === "api.search.brave.com") {
          searchCalls++;
          return new Response('{"error":"upstream unavailable"', {
            status: 503,
            headers: { "content-type": "application/json" },
          });
        }
        return html(productPage({ price: "289.00", priceCurrency: "EUR" }));
      },
      { SEARCH_PROVIDER: "brave", SEARCH_API_KEY: "test-key-not-real" },
    );
    try {
      const result = await runDiscoveryForTrackedProduct({
        prisma,
        discovery: runtime.service,
        logger,
        trackedProductId: tracked.id,
        jobKey: "provider-outage",
      });
      expect(searchCalls).toBeGreaterThan(0);
      expect(result?.status).toBe("PARTIAL");
      expect(result?.offersAccepted).toBe(1);
    } finally {
      await runtime.close();
    }
    const runs = await prisma.searchRun.findMany();
    expect(runs.some((r) => r.status === "FAILED" || r.errorMessage)).toBe(true);
    expect(await prisma.priceObservation.count()).toBe(1);
  }, 30_000);
});

// ---------------------------------------------------------------- retention

describe("data retention", () => {
  it("deletes only old data in a final state and keeps the price history", async () => {
    const now = new Date();
    const ago = (days: number) => new Date(now.getTime() - days * DAY);
    const { product, tracked } = await trackedProduct();

    await prisma.session.createMany({
      data: [
        { userId: user.id, tokenHash: "old-expired", expiresAt: ago(40) },
        { userId: user.id, tokenHash: "old-revoked", expiresAt: ago(-10), revokedAt: ago(31) },
        { userId: user.id, tokenHash: "recent-expired", expiresAt: ago(5) },
      ],
    });
    await prisma.auditLog.createMany({
      data: [
        { actor: "test", action: "old", entityType: "x", createdAt: ago(400) },
        { actor: "test", action: "new", entityType: "x", createdAt: ago(10) },
      ],
    });
    const oldCheck = await prisma.priceCheck.create({
      data: {
        trackedProductId: tracked.id,
        checkKey: "old",
        trigger: "DAILY",
        status: "COMPLETED",
        createdAt: ago(200),
        finishedAt: ago(200),
      },
    });
    await prisma.priceCheck.create({
      data: {
        trackedProductId: tracked.id,
        checkKey: "stuck",
        trigger: "DAILY",
        status: "RUNNING",
        createdAt: ago(200),
      },
    });
    const oldRun = await prisma.searchRun.create({
      data: {
        trackedProductId: tracked.id,
        priceCheckId: oldCheck.id,
        status: "COMPLETED",
        query: "sony",
        country: "BE",
        createdAt: ago(100),
        finishedAt: ago(100),
      },
    });
    const retailer = await prisma.retailer.create({
      data: { name: "Shop", country: "BE", baseUrl: "https://shop.example.be" },
    });
    const offer = await prisma.productOffer.create({
      data: {
        productId: product.id,
        retailerId: retailer.id,
        productUrl: "https://shop.example.be/p",
        productPrice: "10.00",
        shippingCost: "0.00",
        totalPrice: "10.00",
        country: "BE",
      },
    });
    await prisma.priceObservation.create({
      data: {
        offerId: offer.id,
        searchRunId: oldRun.id,
        productPrice: "10.00",
        shippingCost: "0.00",
        totalPrice: "10.00",
        observedAt: ago(1000),
      },
    });
    await outboxEvent(40 * DAY);
    await outboxEvent(null);
    const oldUnprocessed = await prisma.outboxEvent.create({
      data: {
        eventType: OUTBOX_EVENTS.test,
        aggregateId: user.id,
        payload: {},
        createdAt: ago(60),
      },
    });
    const channel = await prisma.notificationChannel.findFirstOrThrow({
      where: { userId: user.id },
    });
    await prisma.notificationLog.createMany({
      data: [
        {
          deliveryKey: "sent-old",
          kind: "TEST",
          channelId: channel.id,
          status: "SENT",
          sentAt: ago(200),
          createdAt: ago(200),
        },
        {
          deliveryKey: "pending-old",
          kind: "TEST",
          channelId: channel.id,
          status: "PENDING",
          createdAt: ago(200),
        },
        {
          deliveryKey: "sent-new",
          kind: "TEST",
          channelId: channel.id,
          status: "SENT",
          sentAt: ago(20),
          createdAt: ago(20),
        },
      ],
    });

    const result = await runRetention(prisma, logger, undefined, now);
    expect(result).toMatchObject({
      sessionsDays: 2,
      auditDays: 1,
      priceChecksDays: 1,
      searchRunsDays: 1,
      outboxDays: 1,
      notificationLogsDays: 1,
      priceObservationsDays: 0,
    });
    // makeUser's own session is active and stays.
    expect((await prisma.session.findMany()).map((s) => s.tokenHash)).not.toContain("old-expired");
    expect(await prisma.session.count({ where: { tokenHash: "recent-expired" } })).toBe(1);
    expect(await prisma.priceCheck.count({ where: { checkKey: "stuck" } })).toBe(1);
    expect(await prisma.outboxEvent.count({ where: { id: oldUnprocessed.id } })).toBe(1);
    expect((await prisma.notificationLog.findMany()).map((l) => l.deliveryKey).sort()).toEqual([
      "pending-old",
      "sent-new",
    ]);
    // Price history stays (only the link to the deleted search run is cleared).
    const observation = await prisma.priceObservation.findFirstOrThrow();
    expect(observation.searchRunId).toBeNull();

    // Idempotent: nothing left to delete.
    const again = await runRetention(prisma, logger, undefined, now);
    expect(Object.values(again).every((n) => n === 0)).toBe(true);
  });
});
