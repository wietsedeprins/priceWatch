import {
  DiscoveryService,
  type DiscoveredOffer,
  type DiscoveryProvider,
  type SearchQuery,
} from "@pricewatch/discovery";
import { createLogger, PRICE_CHECK_JOBS, dailySchedulerId } from "@pricewatch/shared";
import { Queue, QueueEvents, Worker } from "bullmq";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CheckQueue } from "../../apps/api/src/services/checks.js";
import { runDiscoveryForTrackedProduct } from "../../apps/worker/src/discovery/run-discovery.js";
import {
  runPriceCheck,
  type PriceCheckRunResult,
} from "../../apps/worker/src/price-check/check.js";
import { relayOutbox } from "../../apps/worker/src/price-check/outbox.js";
import {
  enqueueDailyChecks,
  syncDailySchedulers,
} from "../../apps/worker/src/price-check/schedule.js";
import { createPriceCheckProcessor } from "../../apps/worker/src/processor.js";
import { makeApp, makeUser, prisma, resetDatabase, type TestUser } from "./helpers.js";
import { REDIS_URL } from "./setup.js";

const logger = createLogger({ service: "test", level: "silent" });
const EAN = "8712345678906";

/** A shop offer in a scripted check: price and (optional) shipping to Belgium. */
interface ShopPrice {
  shop: string;
  price: string;
  /** Omitted: shipping unknown. */
  shipping?: string;
  inStock?: boolean;
}

/** Discovery provider returning exactly the scripted offers (exact EAN matches, BE). */
class ScriptedProvider implements DiscoveryProvider {
  readonly name = "scripted";
  readonly sourceType = "SEARCH_API" as const;
  readonly priority = 10;
  constructor(private readonly shops: ShopPrice[]) {}
  async search(query: SearchQuery): Promise<DiscoveredOffer[]> {
    return this.shops.map((s) => {
      const url = `https://www.pricewatch-mock-${s.shop}.be/p/${EAN}`;
      const offer: DiscoveredOffer = {
        title: "Acme Blender 3000",
        url,
        retailerName: s.shop,
        currency: "EUR",
        country: query.country,
        condition: "NEW",
        inStock: s.inStock ?? true,
        priceIncludesVat: true,
        deliversToBelgium: true,
        provider: this.name,
        sourceType: "JSON_LD",
        sourceUrl: url,
        extractedAt: new Date().toISOString(),
        ean: EAN,
        brand: "Acme",
        model: "Blender 3000",
        productPrice: s.price,
      };
      if (s.shipping !== undefined) offer.shippingCost = s.shipping;
      return offer;
    });
  }
}

let app: FastifyInstance;
let user: TestUser;

beforeAll(async () => {
  app = await makeApp();
});
beforeEach(async () => {
  await resetDatabase();
  user = await makeUser();
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

async function createTracked(
  extra: Record<string, unknown> = {},
  headers: { authorization: string } = user.headers,
) {
  const res = await app.inject({
    method: "POST",
    url: "/api/products",
    headers,
    payload: {
      name: "Acme Blender 3000",
      brand: "Acme",
      model: "Blender 3000",
      ean: EAN,
      countries: ["BE"],
      ...extra,
    },
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; productId: string };
}

async function setRule(id: string, payload: Record<string, unknown>) {
  const res = await app.inject({
    method: "POST",
    url: `/api/products/${id}/threshold`,
    headers: user.headers,
    payload,
  });
  expect(res.statusCode).toBe(200);
}

const discoverWith =
  (shops: ShopPrice[], hooks: { afterPersist?: () => void } = {}) =>
  async (p: { trackedProductId: string; jobKey: string; priceCheckId: string }) => {
    const result = await runDiscoveryForTrackedProduct({
      prisma,
      logger,
      discovery: new DiscoveryService({
        providers: [new ScriptedProvider(shops)],
        providerTimeoutMs: 2000,
      }),
      ...p,
    });
    hooks.afterPersist?.();
    return result;
  };

function check(trackedProductId: string, checkKey: string, shops: ShopPrice[]) {
  return runPriceCheck(
    { prisma, logger, discover: discoverWith(shops) },
    { trackedProductId, checkKey, trigger: "daily" },
  );
}

const alertsOf = (trackedProductId: string) =>
  prisma.alert.findMany({ where: { trackedProductId }, orderBy: { createdAt: "asc" } });

function completed(r: PriceCheckRunResult) {
  if (r.status !== "completed") throw new Error(`expected completed, got ${JSON.stringify(r)}`);
  return r;
}

describe("threshold alerts", () => {
  it("alerts when the total price crosses the threshold, with outbox event in the same transaction", async () => {
    const p = await createTracked({ thresholdPrice: "100.00" });
    const r = completed(
      await check(p.id, "check_1", [
        { shop: "alpha", price: "95.00", shipping: "4.99" }, // 99.99
        { shop: "beta", price: "99.00", shipping: "5.00" }, // 104.00
      ]),
    );
    expect(r.outcome).toBe("COMPLETED");
    expect(r.evaluation.alertsCreated).toBe(1);

    const [alert] = await alertsOf(p.id);
    expect(alert).toMatchObject({ ruleType: "BELOW_THRESHOLD", status: "PENDING" });
    expect(alert!.observedPrice.toFixed(2)).toBe("99.99");
    expect(alert!.thresholdPrice!.toFixed(2)).toBe("100.00");
    expect(alert!.dedupeKey).toMatch(/^[a-f0-9]{64}$/);

    const events = await prisma.alertEvent.findMany({ where: { alertId: alert!.id } });
    expect(events.map((e) => e.eventType)).toEqual(["created"]);
    const outbox = await prisma.outboxEvent.findMany({ where: { aggregateId: alert!.id } });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ eventType: "alert.created", processedAt: null });
    expect(outbox[0]!.payload).toMatchObject({
      userId: user.id,
      trackedProductId: p.id,
      ruleType: "BELOW_THRESHOLD",
      observedPrice: "99.99",
      message: "Totaalprijs € 99,99 ligt onder je drempel van € 100,00",
    });

    const pc = await prisma.priceCheck.findUniqueOrThrow({ where: { checkKey: "check_1" } });
    expect(pc).toMatchObject({
      status: "COMPLETED",
      offersFound: 2,
      offersEligible: 2,
      alertsCreated: 1,
    });
    expect(pc.bestTotalPrice!.toFixed(2)).toBe("99.99");
    expect(pc.bestOfferId).toBe(alert!.offerId);
  });

  it("does not alert when the threshold is not crossed (BELOW is strict, EQUALS is not)", async () => {
    const p = await createTracked({ thresholdPrice: "100.00" });
    completed(await check(p.id, "check_1", [{ shop: "alpha", price: "95.01", shipping: "4.99" }]));
    expect(await alertsOf(p.id)).toHaveLength(0);

    await setRule(p.id, { type: "EQUALS_THRESHOLD", thresholdPrice: "100.00" });
    completed(await check(p.id, "check_2", [{ shop: "alpha", price: "95.01", shipping: "4.99" }]));
    expect((await alertsOf(p.id)).map((a) => a.ruleType)).toEqual(["EQUALS_THRESHOLD"]);
  });

  it("never alerts on unknown shipping, however low the price", async () => {
    const p = await createTracked({ thresholdPrice: "100.00" });
    const r = completed(await check(p.id, "check_1", [{ shop: "alpha", price: "10.00" }]));
    expect(r.evaluation.alertsCreated).toBe(0);
    expect(await alertsOf(p.id)).toHaveLength(0);
    const obs = await prisma.priceObservation.findMany();
    expect(obs).toHaveLength(1);
    expect(obs[0]).toMatchObject({ shippingCost: null, alertEligible: false });
    const pc = await prisma.priceCheck.findUniqueOrThrow({ where: { checkKey: "check_1" } });
    expect(pc).toMatchObject({ offersFound: 1, offersEligible: 0, bestTotalPrice: null });
    expect(await prisma.outboxEvent.count()).toBe(0);
  });

  it("does not alert on out-of-stock offers", async () => {
    const p = await createTracked({ thresholdPrice: "100.00" });
    completed(
      await check(p.id, "check_1", [
        { shop: "alpha", price: "50.00", shipping: "0.00", inStock: false },
      ]),
    );
    expect(await alertsOf(p.id)).toHaveLength(0);
  });
});

describe("history based rules", () => {
  it("handles a price increase without alerts and records the change", async () => {
    const p = await createTracked({ thresholdPrice: "100.00" });
    await setRule(p.id, { type: "PERCENTAGE_DROP", percentage: "5.00" });
    await setRule(p.id, { type: "NEW_LOWEST_PRICE" });
    completed(await check(p.id, "check_1", [{ shop: "alpha", price: "90.00", shipping: "0.00" }]));
    expect((await alertsOf(p.id)).map((a) => a.ruleType)).toEqual(["BELOW_THRESHOLD"]);

    const r = completed(
      await check(p.id, "check_2", [{ shop: "alpha", price: "120.00", shipping: "0.00" }]),
    );
    expect(r.evaluation.alertsCreated).toBe(0);
    expect(r.evaluation.stats).toMatchObject({
      previousBest: "90.00",
      historicalLow: "90.00",
      changePercent: "33.33",
      isNewLow: false,
    });
    expect(await alertsOf(p.id)).toHaveLength(1);
  });

  it("alerts on a new lowest price and a percentage drop, once", async () => {
    const p = await createTracked();
    await setRule(p.id, { type: "NEW_LOWEST_PRICE" });
    await setRule(p.id, { type: "PERCENTAGE_DROP", percentage: "5.00" });

    const first = completed(
      await check(p.id, "check_1", [{ shop: "alpha", price: "120.00", shipping: "0.00" }]),
    );
    expect(first.evaluation.alertsCreated).toBe(0); // the first check only builds history

    const second = completed(
      await check(p.id, "check_2", [{ shop: "alpha", price: "110.00", shipping: "0.00" }]),
    );
    expect(second.evaluation.stats).toMatchObject({ changePercent: "-8.33", isNewLow: true });
    expect((await alertsOf(p.id)).map((a) => a.ruleType).sort()).toEqual([
      "NEW_LOWEST_PRICE",
      "PERCENTAGE_DROP",
    ]);

    // Same price the next day: not a new low, no drop, nothing new.
    const third = completed(
      await check(p.id, "check_3", [{ shop: "alpha", price: "110.00", shipping: "0.00" }]),
    );
    expect(third.evaluation.alertsCreated).toBe(0);
    expect(await alertsOf(p.id)).toHaveLength(2);

    const res = await app.inject({
      method: "GET",
      url: `/api/products/${p.id}`,
      headers: user.headers,
    });
    expect(res.json().priceStats).toMatchObject({
      bestTotalPrice: "110.00",
      previousBestPrice: "110.00",
      changePercent: "0.00",
      lowestEver: "110.00",
      lastCheckStatus: "COMPLETED",
    });
  });

  it("alerts on a new offer once the product has a history", async () => {
    const p = await createTracked();
    await setRule(p.id, { type: "NEW_OFFER" });
    completed(await check(p.id, "check_1", [{ shop: "alpha", price: "100.00", shipping: "0.00" }]));
    expect(await alertsOf(p.id)).toHaveLength(0);
    completed(
      await check(p.id, "check_2", [
        { shop: "alpha", price: "100.00", shipping: "0.00" },
        { shop: "gamma", price: "130.00", shipping: "0.00" },
        { shop: "delta", price: "90.00" }, // unknown shipping: not eligible
      ]),
    );
    const alerts = await prisma.alert.findMany({
      where: { trackedProductId: p.id },
      include: { offer: { select: { productUrl: true } } },
    });
    expect(alerts.map((a) => [a.ruleType, a.offer?.productUrl])).toEqual([
      ["NEW_OFFER", `https://www.pricewatch-mock-gamma.be/p/${EAN}`],
    ]);
  });

  it("does not alert twice for the same price level on a later check", async () => {
    const p = await createTracked({ thresholdPrice: "100.00" });
    completed(await check(p.id, "check_1", [{ shop: "alpha", price: "90.00", shipping: "0.00" }]));
    completed(await check(p.id, "check_2", [{ shop: "alpha", price: "90.00", shipping: "0.00" }]));
    expect(await alertsOf(p.id)).toHaveLength(1);
    // A lower price level is a new alert.
    completed(await check(p.id, "check_3", [{ shop: "alpha", price: "85.00", shipping: "0.00" }]));
    expect((await alertsOf(p.id)).map((a) => a.observedPrice.toFixed(2))).toEqual([
      "90.00",
      "85.00",
    ]);
  });

  it("keeps alerts per user apart for the same shared offer", async () => {
    const other = await makeUser("other");
    const mine = await createTracked({ thresholdPrice: "100.00" });
    const theirs = await createTracked({ thresholdPrice: "100.00" }, other.headers);
    const shops = [{ shop: "alpha", price: "90.00", shipping: "0.00" }];
    completed(await check(mine.id, "check_a", shops));
    completed(await check(theirs.id, "check_b", shops));
    const [a] = await alertsOf(mine.id);
    const [b] = await alertsOf(theirs.id);
    expect(a!.offerId).toBe(b!.offerId);
    expect(a!.dedupeKey).not.toBe(b!.dedupeKey);
  });
});

describe("duplicate execution and worker restart", () => {
  it("ignores a second execution of a finished check", async () => {
    const p = await createTracked({ thresholdPrice: "100.00" });
    const shops = [{ shop: "alpha", price: "90.00", shipping: "0.00" }];
    completed(await check(p.id, "check_1", shops));
    const again = await check(p.id, "check_1", shops);
    expect(again).toMatchObject({ status: "skipped", reason: "Price check already finished" });
    expect(await alertsOf(p.id)).toHaveLength(1);
    expect(await prisma.priceObservation.count()).toBe(1);
    expect(await prisma.outboxEvent.count()).toBe(1);
  });

  it("stores everything once when the same job runs twice concurrently", async () => {
    const p = await createTracked({ thresholdPrice: "100.00" });
    await setRule(p.id, { type: "NEW_OFFER" });
    const shops = [
      { shop: "alpha", price: "90.00", shipping: "0.00" },
      { shop: "beta", price: "95.00", shipping: "1.00" },
    ];
    await Promise.all([check(p.id, "check_1", shops), check(p.id, "check_1", shops)]);
    expect(await prisma.priceCheck.count()).toBe(1);
    expect(await prisma.priceObservation.count()).toBe(2);
    expect(await alertsOf(p.id)).toHaveLength(1);
    expect(await prisma.outboxEvent.count()).toBe(1);
  });

  it("recovers after a crash between storing prices and evaluating (worker restart)", async () => {
    const p = await createTracked({ thresholdPrice: "100.00" });
    const shops = [{ shop: "alpha", price: "90.00", shipping: "0.00" }];
    const crash = runPriceCheck(
      {
        prisma,
        logger,
        discover: discoverWith(shops, {
          afterPersist: () => {
            throw new Error("worker killed");
          },
        }),
      },
      { trackedProductId: p.id, checkKey: "check_1", trigger: "daily" },
    );
    await expect(crash).rejects.toThrow("worker killed");
    const running = await prisma.priceCheck.findUniqueOrThrow({ where: { checkKey: "check_1" } });
    expect(running.status).toBe("RUNNING");
    expect(await alertsOf(p.id)).toHaveLength(0);

    // The retried job (same id) reuses the check and the stored runs.
    const r = completed(await check(p.id, "check_1", shops));
    expect(r.discovery.persisted).toMatchObject({ runsCreated: 0, runsSkipped: 1 });
    expect(r.evaluation.alertsCreated).toBe(1);
    const done = await prisma.priceCheck.findUniqueOrThrow({ where: { checkKey: "check_1" } });
    expect(done).toMatchObject({ status: "COMPLETED", attempts: 2 });
    expect(await prisma.priceObservation.count()).toBe(1);
  });

  it("marks a check FAILED when every source failed, without alerts", async () => {
    const p = await createTracked({ thresholdPrice: "100.00" });
    const failing: DiscoveryProvider = {
      name: "down",
      sourceType: "SEARCH_API",
      priority: 10,
      search: async () => {
        throw new Error("outage");
      },
    };
    const r = await runPriceCheck(
      {
        prisma,
        logger,
        discover: (q) =>
          runDiscoveryForTrackedProduct({
            prisma,
            logger,
            discovery: new DiscoveryService({ providers: [failing], providerTimeoutMs: 2000 }),
            ...q,
          }),
      },
      { trackedProductId: p.id, checkKey: "check_1", trigger: "manual" },
    );
    expect(completed(r).outcome).toBe("FAILED");
    const pc = await prisma.priceCheck.findUniqueOrThrow({ where: { checkKey: "check_1" } });
    expect(pc).toMatchObject({ status: "FAILED", trigger: "MANUAL" });
    // A failed check is never the reference for the next one.
    await setRule(p.id, { type: "PERCENTAGE_DROP", percentage: "1.00" });
    const next = completed(
      await check(p.id, "check_2", [{ shop: "a", price: "50.00", shipping: "0.00" }]),
    );
    expect(next.evaluation.stats?.previousBest).toBeNull();
  });

  it("skips inactive products", async () => {
    const p = await createTracked({ thresholdPrice: "100.00" });
    await app.inject({ method: "DELETE", url: `/api/products/${p.id}`, headers: user.headers });
    const r = await check(p.id, "check_1", [{ shop: "alpha", price: "1.00", shipping: "0.00" }]);
    expect(r).toEqual({ status: "skipped", reason: "Tracked product missing or inactive" });
    expect(await prisma.priceCheck.count()).toBe(0);
  });
});

describe("BullMQ: schedulers, fan-out, retries and the outbox", () => {
  const prefix = `pwtest-${randomUUID().slice(0, 8)}`;
  let connection: Redis;
  let queue: Queue;

  beforeAll(() => {
    connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
  });
  beforeEach(async () => {
    queue = new Queue(`price-check-${randomUUID().slice(0, 8)}`, { connection, prefix });
  });
  afterAll(async () => {
    await connection.quit();
  });

  it("keeps one DST-aware daily scheduler per user in sync with the settings", async () => {
    const p = await createTracked();
    try {
      expect(await syncDailySchedulers(prisma, queue, logger)).toEqual({
        upserted: 1,
        unchanged: 0,
        removed: 0,
      });
      const s = await queue.getJobScheduler(dailySchedulerId(user.id));
      expect(s).toMatchObject({ pattern: "0 7 * * *", tz: "Europe/Brussels", name: "daily-run" });
      // Idempotent: nothing changes on the next sync.
      expect(await syncDailySchedulers(prisma, queue, logger)).toMatchObject({ unchanged: 1 });
      expect(await queue.getJobSchedulersCount()).toBe(1);

      await prisma.userSettings.update({
        where: { userId: user.id },
        data: { dailyCheckTime: "06:30" },
      });
      expect(await syncDailySchedulers(prisma, queue, logger)).toMatchObject({ upserted: 1 });
      expect(await queue.getJobScheduler(dailySchedulerId(user.id))).toMatchObject({
        pattern: "30 6 * * *",
      });

      await app.inject({ method: "DELETE", url: `/api/products/${p.id}`, headers: user.headers });
      expect(await syncDailySchedulers(prisma, queue, logger)).toMatchObject({ removed: 1 });
      expect(await queue.getJobSchedulersCount()).toBe(0);
    } finally {
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });

  it("enqueues each daily product once per local day, however often the daily run fires", async () => {
    const a = await createTracked();
    const b = await createTracked({ name: "Acme Toaster", ean: "4006381333931", model: "T1" });
    await prisma.trackedProduct.update({ where: { id: b.id }, data: { frequency: "MANUAL" } });
    const c = await createTracked({ name: "Acme Kettle", ean: "5901234123457", model: "K1" });
    try {
      // 05:00 UTC = 07:00 CEST on 28 March 2027 (the day DST starts).
      const at = new Date("2027-03-28T05:00:00Z");
      expect(
        await enqueueDailyChecks(prisma, queue, logger, { userId: user.id, scheduledAt: at }),
      ).toEqual({
        checkDate: "2027-03-28",
        enqueued: 2,
      });
      await enqueueDailyChecks(prisma, queue, logger, { userId: user.id, scheduledAt: at });
      const jobs = await queue.getJobs(["waiting", "delayed", "prioritized"]);
      expect(jobs.map((j) => j.id).sort()).toEqual(
        [`check_${a.id}_20270328`, `check_${c.id}_20270328`].sort(),
      );
      expect(jobs[0]!.opts.attempts).toBe(4);
      expect(jobs[0]!.opts.backoff).toEqual({ type: "exponential", delay: 30_000 });
    } finally {
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });

  it("retries a failed check with backoff and still creates one alert", async () => {
    const p = await createTracked({ thresholdPrice: "100.00" });
    const shops = [{ shop: "alpha", price: "90.00", shipping: "0.00" }];
    let attempt = 0;
    const processor = createPriceCheckProcessor(logger, {
      runCheck: (params) =>
        runPriceCheck(
          {
            prisma,
            logger,
            discover: discoverWith(shops, {
              afterPersist: () => {
                attempt++;
                if (attempt === 1) throw new Error("transient failure after persisting");
              },
            }),
          },
          params,
        ),
      enqueueDailyChecks: async () => ({ checkDate: null, enqueued: 0 }),
      syncSchedulers: async () => ({ upserted: 0, unchanged: 0, removed: 0 }),
      lock: { redis: connection, ttlMs: 60_000 },
    });
    const worker = new Worker(queue.name, processor, { connection, prefix, concurrency: 2 });
    const events = new QueueEvents(queue.name, { connection: connection.duplicate(), prefix });
    try {
      await events.waitUntilReady();
      const data = { trigger: "daily", trackedProductId: p.id, checkDate: "2027-03-28" };
      const opts = {
        jobId: `check_${p.id}_20270328`,
        attempts: 3,
        backoff: { type: "fixed", delay: 50 },
      };
      const job = await queue.add(PRICE_CHECK_JOBS.checkProduct, data, opts);
      // A duplicate add with the same job id is ignored by BullMQ.
      await queue.add(PRICE_CHECK_JOBS.checkProduct, data, opts);
      const result = await job.waitUntilFinished(events, 20_000);
      expect(result).toMatchObject({ status: "completed", evaluation: { alertsCreated: 1 } });
      expect(attempt).toBe(2);
      expect(await alertsOf(p.id)).toHaveLength(1);
      expect(await prisma.priceCheck.findFirstOrThrow()).toMatchObject({
        attempts: 2,
        status: "COMPLETED",
      });
      expect(await connection.exists(`pricewatch:lock:price-check:${p.id}`)).toBe(0);
    } finally {
      await worker.close();
      await events.close();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });

  it("relays outbox events to the notifications queue exactly once", async () => {
    const p = await createTracked({ thresholdPrice: "100.00" });
    completed(await check(p.id, "check_1", [{ shop: "alpha", price: "90.00", shipping: "0.00" }]));
    const event = await prisma.outboxEvent.findFirstOrThrow();
    const notifications = new Queue(`notifications-${randomUUID().slice(0, 8)}`, {
      connection,
      prefix,
    });
    try {
      // A broken queue leaves the event unprocessed and records the error.
      const broken = { add: async () => Promise.reject(new Error("redis down")) };
      expect(await relayOutbox(prisma, broken, logger)).toEqual({ relayed: 0, failed: 1 });
      expect(await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject(
        {
          processedAt: null,
          attempts: 1,
          lastError: "Error: redis down",
        },
      );

      expect(await relayOutbox(prisma, notifications, logger)).toEqual({ relayed: 1, failed: 0 });
      expect(await relayOutbox(prisma, notifications, logger)).toEqual({ relayed: 0, failed: 0 });
      const jobs = await notifications.getJobs(["waiting"]);
      expect(jobs.map((j) => [j.id, j.name, j.data])).toEqual([
        [`outbox_${event.id}`, "alert.created", { outboxEventId: event.id }],
      ]);
      const done = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
      expect(done.processedAt).not.toBeNull();

      // Crash between queueing and marking processed: re-queueing is a no-op.
      await prisma.outboxEvent.update({ where: { id: event.id }, data: { processedAt: null } });
      expect(await relayOutbox(prisma, notifications, logger)).toEqual({ relayed: 1, failed: 0 });
      expect(await notifications.getJobCounts("waiting")).toEqual({ waiting: 1 });
    } finally {
      await notifications.obliterate({ force: true });
      await notifications.close();
    }
  });
});

describe("API: manual checks and check log", () => {
  function fakeQueue() {
    const jobs = new Map<string, { name: string; data: unknown; opts: unknown }>();
    const queue: CheckQueue = {
      add: async (name, data, opts) => {
        if (!jobs.has(opts.jobId)) jobs.set(opts.jobId, { name, data, opts });
      },
      getJob: async (id) => jobs.get(id),
    };
    return { queue, jobs };
  }

  it("queues 'Controleer nu' once per minute, audits it and isolates users", async () => {
    const { queue, jobs } = fakeQueue();
    const api = await makeApp({ checkQueue: queue });
    try {
      const p = await createTracked();
      const first = await api.inject({
        method: "POST",
        url: `/api/products/${p.id}/check`,
        headers: user.headers,
      });
      expect(first.statusCode).toBe(202);
      expect(first.json()).toMatchObject({ productId: p.id, queued: true });
      expect(first.json().jobId).toMatch(new RegExp(`^manual_${p.id}_\\d+$`));
      const second = await api.inject({
        method: "POST",
        url: `/api/products/${p.id}/check`,
        headers: user.headers,
      });
      expect(second.json()).toMatchObject({ queued: false, jobId: first.json().jobId });
      expect(jobs.size).toBe(1);
      expect([...jobs.values()][0]).toMatchObject({
        name: "check-product",
        data: { trigger: "manual", trackedProductId: p.id },
      });
      expect(
        await prisma.auditLog.count({
          where: { action: "product.check_requested", entityId: p.id },
        }),
      ).toBe(1);

      const other = await makeUser("other");
      const foreign = await api.inject({
        method: "POST",
        url: `/api/products/${p.id}/check`,
        headers: other.headers,
      });
      expect(foreign.statusCode).toBe(404);

      await api.inject({ method: "DELETE", url: `/api/products/${p.id}`, headers: user.headers });
      const inactive = await api.inject({
        method: "POST",
        url: `/api/products/${p.id}/check`,
        headers: user.headers,
      });
      expect(inactive.statusCode).toBe(409);
    } finally {
      await api.close();
    }
  });

  it("queues all active products with POST /api/checks", async () => {
    const { queue, jobs } = fakeQueue();
    const api = await makeApp({ checkQueue: queue });
    try {
      await createTracked();
      await createTracked({ name: "Acme Toaster", ean: "4006381333931", model: "T1" });
      const res = await api.inject({ method: "POST", url: "/api/checks", headers: user.headers });
      expect(res.statusCode).toBe(202);
      expect(res.json()).toMatchObject({ requested: 2, queued: 2 });
      expect(jobs.size).toBe(2);
    } finally {
      await api.close();
    }
  });

  it("answers 503 when no queue is configured and lists the check log", async () => {
    const p = await createTracked({ thresholdPrice: "100.00" });
    const unavailable = await app.inject({
      method: "POST",
      url: `/api/products/${p.id}/check`,
      headers: user.headers,
    });
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.json().error.code).toBe("SERVICE_UNAVAILABLE");

    completed(await check(p.id, "check_1", [{ shop: "alpha", price: "90.00", shipping: "0.00" }]));
    const log = await app.inject({
      method: "GET",
      url: `/api/products/${p.id}/checks`,
      headers: user.headers,
    });
    expect(log.statusCode).toBe(200);
    expect(log.json().data).toEqual([
      expect.objectContaining({
        trigger: "DAILY",
        status: "COMPLETED",
        bestTotalPrice: "90.00",
        alertsCreated: 1,
        offersEligible: 1,
      }),
    ]);
    const other = await makeUser("other");
    const foreign = await app.inject({
      method: "GET",
      url: `/api/products/${p.id}/checks`,
      headers: other.headers,
    });
    expect(foreign.statusCode).toBe(404);

    const alerts = await app.inject({ method: "GET", url: "/api/alerts", headers: user.headers });
    expect(alerts.json().data).toEqual([
      expect.objectContaining({
        ruleType: "BELOW_THRESHOLD",
        observedPrice: "90.00",
        status: "PENDING",
      }),
    ]);
  });
});
