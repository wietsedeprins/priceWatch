import {
  DiscoveryService,
  InMemoryDomainRateLimiter,
  MockDiscoveryProvider,
  RedisDomainRateLimiter,
} from "@pricewatch/discovery";
import { createLogger } from "@pricewatch/shared";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { persistDiscoveryReport } from "../../apps/worker/src/discovery/persist.js";
import { runDiscoveryForTrackedProduct } from "../../apps/worker/src/discovery/run-discovery.js";
import { makeApp, makeUser, prisma, resetDatabase, type TestUser } from "./helpers.js";

const logger = createLogger({ service: "test", level: "silent" });
const EAN = "8712345678906";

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

async function createTracked(payload: Record<string, unknown>) {
  const res = await app.inject({
    method: "POST",
    url: "/api/products",
    headers: user.headers,
    payload,
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; productId: string };
}

const mockService = (opts: ConstructorParameters<typeof MockDiscoveryProvider>[0] = {}) =>
  new DiscoveryService({ providers: [new MockDiscoveryProvider(opts)], providerTimeoutMs: 2000 });

describe("discovery persistence", () => {
  it("stores runs, results with provenance, retailers, offers and observations for all countries", async () => {
    const tracked = await createTracked({
      name: "Sony WH-1000XM5",
      brand: "Sony",
      model: "WH-1000XM5",
      ean: EAN,
    });
    const result = await runDiscoveryForTrackedProduct({
      prisma,
      discovery: mockService(),
      logger,
      trackedProductId: tracked.id,
      jobKey: "job:1",
    });
    expect(result).toMatchObject({ status: "COMPLETED", offersAccepted: 8, offersVerified: 8 });

    const runs = await prisma.searchRun.findMany({ where: { trackedProductId: tracked.id } });
    expect(runs.map((r) => r.country).sort()).toEqual(["BE", "DE", "FR", "NL"]);
    expect(runs.every((r) => r.status === "COMPLETED" && r.runKey?.startsWith("job:1:"))).toBe(
      true,
    );

    const rejected = await prisma.searchResult.findMany({ where: { accepted: false } });
    expect(rejected.map((r) => r.rejectionReason)).toEqual(
      expect.arrayContaining([
        "Prijs exclusief btw",
        "Levert niet in België",
        "Accessoire, niet het product zelf",
      ]),
    );
    const accepted = await prisma.searchResult.findFirstOrThrow({ where: { accepted: true } });
    expect(accepted.extractedData).toMatchObject({
      provider: "mock",
      sourceType: "JSON_LD",
      sourceUrl: expect.any(String),
    });

    // Retailer identity: one retailer per registrable domain.
    const domains = await prisma.retailerDomain.findMany({ orderBy: { domain: "asc" } });
    expect(domains.map((d) => d.domain)).toContain("pricewatch-mock-bestshop.be");
    expect(new Set(domains.map((d) => d.domain)).size).toBe(domains.length);

    const offers = await prisma.productOffer.findMany({ where: { productId: tracked.productId } });
    expect(offers).toHaveLength(8);
    const unknownShipping = offers.filter((o) => o.shippingCost === null);
    expect(unknownShipping).toHaveLength(4);
    for (const o of unknownShipping)
      expect(o.totalPrice.toFixed(2)).toBe(o.productPrice.toFixed(2));
    expect(
      offers.every(
        (o) => o.verifiedAt !== null && o.extractionMethod === "JSON_LD" && o.gtin === EAN,
      ),
    ).toBe(true);

    const observations = await prisma.priceObservation.findMany();
    expect(observations).toHaveLength(8);
    expect(
      observations.every((o) => o.searchRunId && o.sourceUrl && o.extractionMethod === "JSON_LD"),
    ).toBe(true);
  });

  it("is idempotent per job: a retried job stores nothing twice", async () => {
    const tracked = await createTracked({
      name: "Sony WH-1000XM5",
      brand: "Sony",
      model: "WH-1000XM5",
      ean: EAN,
      countries: ["BE"],
    });
    const deps = {
      prisma,
      discovery: mockService(),
      logger,
      trackedProductId: tracked.id,
      jobKey: "job:retry",
    };
    await runDiscoveryForTrackedProduct(deps);
    const second = await runDiscoveryForTrackedProduct(deps);
    expect(second?.persisted).toMatchObject({
      runsCreated: 0,
      runsSkipped: 1,
      observationsCreated: 0,
    });
    expect(await prisma.priceObservation.count()).toBe(2);

    // A new job (next day) adds observations to the same offers.
    await runDiscoveryForTrackedProduct({ ...deps, jobKey: "job:next" });
    expect(await prisma.productOffer.count()).toBe(2);
    expect(await prisma.priceObservation.count()).toBe(4);
  });

  it("re-checks known offer URLs on the next run", async () => {
    const tracked = await createTracked({ name: "Sony WH-1000XM5", ean: EAN, countries: ["NL"] });
    const mock = new MockDiscoveryProvider();
    await runDiscoveryForTrackedProduct({
      prisma,
      discovery: new DiscoveryService({ providers: [mock], providerTimeoutMs: 2000 }),
      logger,
      trackedProductId: tracked.id,
      jobKey: "a",
    });
    await runDiscoveryForTrackedProduct({
      prisma,
      discovery: new DiscoveryService({ providers: [mock], providerTimeoutMs: 2000 }),
      logger,
      trackedProductId: tracked.id,
      jobKey: "b",
    });
    expect(mock.calls[1]!.knownUrls?.sort()).toEqual([
      "https://www.pricewatch-mock-bestshop.nl/p/sony-wh-1000xm5",
      "https://www.pricewatch-mock-megastore.nl/product/sony-wh-1000xm5",
    ]);
  });

  it("records provider failures without storing offers, and skips inactive products", async () => {
    const tracked = await createTracked({ name: "Sony WH-1000XM5", ean: EAN, countries: ["DE"] });
    const result = await runDiscoveryForTrackedProduct({
      prisma,
      discovery: mockService({ failCountries: ["DE"] }),
      logger,
      trackedProductId: tracked.id,
      jobKey: "fail",
    });
    expect(result?.status).toBe("FAILED");
    const run = await prisma.searchRun.findFirstOrThrow();
    expect(run).toMatchObject({ status: "FAILED", resultsFound: 0 });
    expect(run.errorMessage).toMatch(/outage/);
    expect(await prisma.productOffer.count()).toBe(0);

    await app.inject({
      method: "DELETE",
      url: `/api/products/${tracked.id}`,
      headers: user.headers,
    });
    expect(
      await runDiscoveryForTrackedProduct({
        prisma,
        discovery: mockService(),
        logger,
        trackedProductId: tracked.id,
        jobKey: "x",
      }),
    ).toBeNull();
  });

  it("shows discovered offers through the API with unknown shipping flagged", async () => {
    const tracked = await createTracked({ name: "Sony WH-1000XM5", ean: EAN, countries: ["NL"] });
    await runDiscoveryForTrackedProduct({
      prisma,
      discovery: mockService(),
      logger,
      trackedProductId: tracked.id,
      jobKey: "api",
    });
    const res = await app.inject({
      method: "GET",
      url: `/api/products/${tracked.id}/offers`,
      headers: user.headers,
    });
    expect(res.statusCode).toBe(200);
    const offers = res.json().data as {
      shippingKnown: boolean;
      verified: boolean;
      totalPrice: string;
    }[];
    expect(offers.map((o) => [o.shippingKnown, o.verified])).toEqual(
      expect.arrayContaining([
        [true, true],
        [false, true],
      ]),
    );
  });

  it("rejects inconsistent totals in the database (CHECK constraint)", async () => {
    const tracked = await createTracked({ name: "Product X", countries: ["BE"] });
    const retailer = await prisma.retailer.create({ data: { name: "R", baseUrl: "https://r.be" } });
    await expect(
      prisma.productOffer.create({
        data: {
          productId: tracked.productId,
          retailerId: retailer.id,
          productUrl: "https://r.be/1",
          productPrice: "10.00",
          shippingCost: null,
          totalPrice: "14.95", // unknown shipping silently counted: refused
          country: "BE",
        },
      }),
    ).rejects.toThrow(/product_offers_total_consistent/);
  });

  it("does not mix up offers when two jobs persist the same report concurrently", async () => {
    const tracked = await createTracked({ name: "Sony WH-1000XM5", ean: EAN, countries: ["BE"] });
    const report = await mockService().discover({
      target: { name: "Sony WH-1000XM5", ean: EAN, condition: "NEW" },
      countries: ["BE"],
    });
    const params = {
      trackedProductId: tracked.id,
      productId: tracked.productId,
      jobKey: "same",
      report,
    };
    const results = await Promise.all([
      persistDiscoveryReport(prisma, params),
      persistDiscoveryReport(prisma, params),
    ]);
    expect(results.reduce((n, r) => n + r.runsCreated, 0)).toBe(1);
    expect(await prisma.priceObservation.count()).toBe(2);
  });
});

describe("Redis domain rate limiter (shared by worker processes)", () => {
  it("spaces requests to one domain across limiter instances", async () => {
    const redisUrl = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
    const a = new Redis(redisUrl);
    const b = new Redis(redisUrl);
    const prefix = `pricewatch:test:${Date.now()}:`;
    const l1 = new RedisDomainRateLimiter(a, { defaultIntervalMs: 300, keyPrefix: prefix });
    const l2 = new RedisDomainRateLimiter(b, { defaultIntervalMs: 300, keyPrefix: prefix });
    const started = Date.now();
    await Promise.all([l1.acquire("shop.be"), l2.acquire("shop.be"), l1.acquire("shop.be")]);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(550);
    // Another domain is not delayed.
    const t = Date.now();
    await l2.acquire("other.be");
    expect(Date.now() - t).toBeLessThan(200);
    await Promise.all([a.quit(), b.quit()]);
    expect(new InMemoryDomainRateLimiter({ defaultIntervalMs: 1 })).toBeDefined();
  });
});
