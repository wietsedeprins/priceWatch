import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createLogger } from "@pricewatch/shared";
import type { FastifyInstance } from "fastify";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createMcpHttpServer } from "../../mcp/pricewatch-mcp/src/http.js";
import { createMcpServer } from "../../mcp/pricewatch-mcp/src/server.js";
import { ApiClient } from "../../mcp/pricewatch-mcp/src/services/api-client.js";
import { makeApiKey, makeUser, prisma, resetDatabase, type TestUser } from "./helpers.js";
import { buildApp } from "../../apps/api/src/app.js";
import pino from "pino";

const logger = createLogger({ service: "test", level: "silent" });
const queued: string[] = [];
const fakeQueue = {
  add: async (_name: string, _data: unknown, opts: { jobId: string }) => {
    queued.push(opts.jobId);
  },
  getJob: async (jobId: string) => (queued.includes(jobId) ? { id: jobId } : null),
};

let app: FastifyInstance;
let apiUrl: string;
let user: TestUser;

beforeAll(async () => {
  app = await buildApp({
    logger: pino({ level: process.env.DEBUG_API ? "error" : "silent" }),
    checks: { database: async () => true },
    prisma,
    rateLimit: false,
    checkQueue: fakeQueue,
    queueStats: async () => ({ waiting: 2, active: 1, failed: 0 }),
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  apiUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
beforeEach(async () => {
  await resetDatabase();
  queued.length = 0;
  user = await makeUser();
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

async function createTracked(headers = user.headers, extra: Record<string, unknown> = {}) {
  const res = await app.inject({
    method: "POST",
    url: "/api/products",
    headers,
    payload: { name: "Acme Blender 3000", brand: "Acme", countries: ["BE", "DE"], ...extra },
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; productId: string };
}

/** Offers, observations (eligible and not) and finished checks on known days. */
async function seedHistory(tracked: { id: string; productId: string }) {
  const be = await prisma.retailer.create({
    data: { name: "Shop BE", country: "BE", baseUrl: "https://shop.example.be" },
  });
  const de = await prisma.retailer.create({
    data: { name: "Laden DE", country: "DE", baseUrl: "https://laden.example.de" },
  });
  const offer = (retailerId: string, country: "BE" | "DE", total: string) =>
    prisma.productOffer.create({
      data: {
        productId: tracked.productId,
        retailerId,
        productUrl: `https://${country.toLowerCase()}.example/p`,
        productPrice: total,
        shippingCost: "0.00",
        totalPrice: total,
        country,
        inStock: true,
        verifiedAt: new Date(),
        matchScore: "100",
      },
    });
  const offerBe = await offer(be.id, "BE", "200.00");
  const offerDe = await offer(de.id, "DE", "189.00");
  const obs = (offerId: string, total: string, at: string, alertEligible = true) => ({
    offerId,
    productPrice: total,
    shippingCost: alertEligible ? "0.00" : null,
    totalPrice: total,
    observedAt: new Date(at),
    alertEligible,
  });
  await prisma.priceObservation.createMany({
    data: [
      obs(offerBe.id, "210.00", "2026-12-10T08:00:00Z"),
      obs(offerBe.id, "205.00", "2026-12-10T15:00:00Z"),
      obs(offerDe.id, "199.00", "2026-12-10T08:00:00Z"),
      obs(offerDe.id, "150.00", "2026-12-10T09:00:00Z", false), // unknown shipping: ignored
      // 23:30 UTC on 11 Dec = 00:30 on 12 Dec in Brussels
      obs(offerBe.id, "200.00", "2026-12-11T23:30:00Z"),
      obs(offerDe.id, "189.00", "2026-12-12T08:00:00Z"),
    ],
  });
  const check = (key: string, best: string, at: string, extra: Record<string, unknown> = {}) =>
    prisma.priceCheck.create({
      data: {
        trackedProductId: tracked.id,
        checkKey: key,
        trigger: "DAILY",
        status: "COMPLETED",
        bestTotalPrice: best,
        startedAt: new Date(at),
        finishedAt: new Date(at),
        ...extra,
      },
    });
  await check("c1", "199.00", "2026-12-10T06:00:00Z");
  await check("c2", "189.00", "2026-12-12T06:00:00Z", {
    previousBestPrice: "199.00",
    historicalLow: "199.00",
    changePercent: "-5.03",
  });
  return { offerBe, offerDe };
}

const get = (url: string, headers = user.headers) => app.inject({ method: "GET", url, headers });

// ---------------------------------------------------------------- API (dashboard read models)

describe("dashboard API", () => {
  it("price-series: lowest eligible total per Brussels day and country", async () => {
    const tracked = await createTracked();
    await seedHistory(tracked);
    const res = await get(`/api/products/${tracked.id}/price-series?days=365`);
    expect(res.statusCode).toBe(200);
    expect(res.json().points).toEqual([
      { date: "2026-12-10", country: "BE", bestTotalPrice: "205.00" },
      { date: "2026-12-10", country: "DE", bestTotalPrice: "199.00" },
      { date: "2026-12-12", country: "BE", bestTotalPrice: "200.00" },
      { date: "2026-12-12", country: "DE", bestTotalPrice: "189.00" },
    ]);
    const be = await get(`/api/products/${tracked.id}/price-series?days=365&country=BE`);
    expect(be.json().points.map((p: { country: string }) => p.country)).toEqual(["BE", "BE"]);
    // Window excludes old points.
    expect((await get(`/api/products/${tracked.id}/price-series?days=1`)).json().points).toEqual(
      [],
    );
  });

  it("price-series and reports are isolated per user", async () => {
    const tracked = await createTracked();
    await seedHistory(tracked);
    const other = await makeUser("other");
    expect((await get(`/api/products/${tracked.id}/price-series`, other.headers)).statusCode).toBe(
      404,
    );
    const report = await get("/api/reports/savings", other.headers);
    expect(report.json().products).toEqual([]);
    expect(
      (await get(`/api/search-status?productId=${tracked.id}`, other.headers)).statusCode,
    ).toBe(404);
  });

  it("savings report: highest vs current best, threshold distance, exact totals", async () => {
    const tracked = await createTracked(user.headers, { thresholdPrice: "195.00" });
    await seedHistory(tracked);
    const res = await get("/api/reports/savings?days=30");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.totals).toEqual({ products: 1, belowThreshold: 1, savings: "10.00" });
    expect(body.products[0]).toMatchObject({
      productId: tracked.id,
      currentBestPrice: "189.00",
      highestBestPrice: "199.00",
      lowestEver: "189.00",
      thresholdPrice: "195.00",
      distanceToThreshold: "-6.00",
      belowThreshold: true,
      savings: "10.00",
      savingsPercent: "5.03",
    });
  });

  it("search sources and search status show only the user's own runs", async () => {
    const mine = await createTracked();
    const other = await makeUser("other");
    const theirs = await createTracked(other.headers);
    const source = await prisma.searchSource.create({
      data: { name: "mock", type: "SEARCH_API", priority: 10, config: { apiKey: "secret" } },
    });
    const run = (trackedProductId: string, status: "COMPLETED" | "FAILED", accepted: number) =>
      prisma.searchRun.create({
        data: {
          trackedProductId,
          sourceId: source.id,
          status,
          query: "acme blender",
          country: "BE",
          resultsFound: accepted + 1,
          resultsAccepted: accepted,
          startedAt: new Date(),
          finishedAt: new Date(),
          ...(status === "FAILED" ? { errorMessage: "Time-out" } : {}),
        },
      });
    await run(mine.id, "COMPLETED", 3);
    await run(mine.id, "FAILED", 0);
    await run(theirs.id, "COMPLETED", 9);

    const sources = await get("/api/search-sources");
    expect(sources.statusCode).toBe(200);
    const [s] = sources.json().data;
    expect(s).toMatchObject({ name: "mock", runs: 2, completed: 1, failed: 1, resultsAccepted: 3 });
    expect(JSON.stringify(sources.json())).not.toContain("secret");

    const status = await get("/api/search-status");
    expect(status.json().recentSearches).toHaveLength(2);
    expect(
      status.json().recentSearches.every((r: { productId: string }) => r.productId === mine.id),
    ).toBe(true);
  });

  it("only admins can switch a search source (shared by all users)", async () => {
    const source = await prisma.searchSource.create({
      data: { name: "feed", type: "PRODUCT_FEED" },
    });
    const readWrite = await makeApiKey(user, ["read", "write"]);
    const denied = await app.inject({
      method: "PATCH",
      url: `/api/search-sources/${source.id}`,
      headers: readWrite.headers,
      payload: { enabled: false },
    });
    expect(denied.statusCode).toBe(403);
    // A session has every scope, but a USER role may not change shared sources.
    const asUser = await app.inject({
      method: "PATCH",
      url: `/api/search-sources/${source.id}`,
      headers: user.headers,
      payload: { enabled: false },
    });
    expect(asUser.statusCode).toBe(403);
    await prisma.user.update({ where: { id: user.id }, data: { role: "ADMIN" } });
    const admin = await makeApiKey(user, ["read", "write", "admin"]);
    const ok = await app.inject({
      method: "PATCH",
      url: `/api/search-sources/${source.id}`,
      headers: admin.headers,
      payload: { enabled: false },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().enabled).toBe(false);
    expect(await prisma.auditLog.count({ where: { action: "search_source.disable" } })).toBe(1);
  });

  it("system status: health, queue, schedule and own 24h counts", async () => {
    const tracked = await createTracked();
    await prisma.priceCheck.create({
      data: { trackedProductId: tracked.id, checkKey: "now", trigger: "MANUAL", status: "RUNNING" },
    });
    const other = await makeUser("other");
    const theirs = await createTracked(other.headers);
    await prisma.priceCheck.create({
      data: { trackedProductId: theirs.id, checkKey: "theirs", trigger: "DAILY", status: "FAILED" },
    });
    const res = await get("/api/system/status");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: "ok",
      services: { database: "up" },
      queue: { waiting: 2, active: 1 },
      schedule: { dailyCheckTime: "07:00", timezone: "Europe/Brussels" },
      products: { active: 1, limit: 25 },
      checksLast24h: { RUNNING: 1 },
    });
    expect(res.json().checksLast24h.FAILED).toBeUndefined();
  });

  it("active alerts filter and resolve (owner only, audited, idempotent)", async () => {
    const tracked = await createTracked();
    const alert = await prisma.alert.create({
      data: {
        trackedProductId: tracked.id,
        ruleType: "BELOW_THRESHOLD",
        observedPrice: "189.00",
        thresholdPrice: "195.00",
        dedupeKey: "k1",
        status: "SENT",
      },
    });
    expect((await get("/api/alerts?active=true")).json().data).toHaveLength(1);
    const other = await makeUser("other");
    const foreign = await app.inject({
      method: "POST",
      url: `/api/alerts/${alert.id}/resolve`,
      headers: other.headers,
    });
    expect(foreign.statusCode).toBe(404);
    for (let i = 0; i < 2; i++) {
      const res = await app.inject({
        method: "POST",
        url: `/api/alerts/${alert.id}/resolve`,
        headers: user.headers,
      });
      expect(res.statusCode).toBe(200);
    }
    expect((await get("/api/alerts?active=true")).json().data).toHaveLength(0);
    expect((await get("/api/alerts?active=false")).json().data).toHaveLength(1);
    expect(
      await prisma.alertEvent.count({ where: { alertId: alert.id, eventType: "RESOLVED" } }),
    ).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "alert.resolve" } })).toBe(1);
  });
});

// ---------------------------------------------------------------- MCP against the real API

async function mcpClient(key: string) {
  const server = createMcpServer(new ApiClient({ baseUrl: apiUrl, apiKey: key }));
  const [c, s] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "it", version: "1" });
  await Promise.all([server.connect(s), client.connect(c)]);
  return client;
}

const json = (r: unknown) => {
  const text = (r as { content: { text: string }[] }).content[0]!.text;
  return JSON.parse(text.slice(text.indexOf("{"))) as Record<string, unknown>;
};

describe("MCP tools against the real API", () => {
  it("full CRUD: add, list, get, update, threshold, check, remove", async () => {
    const key = await makeApiKey(user, ["read", "write"]);
    const mcp = await mcpClient(key.key);

    const added = await mcp.callTool({
      name: "add_product",
      arguments: {
        name: "Sony WH-1000XM5",
        brand: "Sony",
        ean: "4548736132610",
        thresholdPrice: "299,50",
      },
    });
    expect(added.isError, JSON.stringify(added.content)).toBeFalsy();
    const id = json(added).id as string;

    const list = json(await mcp.callTool({ name: "list_products", arguments: {} }));
    expect((list.data as { id: string }[]).map((p) => p.id)).toEqual([id]);

    const updated = json(
      await mcp.callTool({
        name: "update_product",
        arguments: { productId: id, countries: ["BE"] },
      }),
    );
    expect(updated.countries).toEqual(["BE"]);

    await mcp.callTool({
      name: "set_price_threshold",
      arguments: { productId: id, type: "PERCENTAGE_DROP", percentage: 10 },
    });
    const detail = json(await mcp.callTool({ name: "get_product", arguments: { productId: id } }));
    expect(
      (detail.rules as { type: string; thresholdPrice: string | null }[]).map((r) => [
        r.type,
        r.thresholdPrice,
      ]),
    ).toEqual([
      ["BELOW_THRESHOLD", "299.50"],
      ["PERCENTAGE_DROP", null],
    ]);

    const check = await mcp.callTool({ name: "run_price_check", arguments: { productId: id } });
    expect(check.isError).toBeFalsy();
    expect(queued).toHaveLength(1);
    const search = await mcp.callTool({ name: "search_product", arguments: { productId: id } });
    expect((search.content as { text: string }[])[0]!.text).toContain("loopt al");

    const removed = await mcp.callTool({ name: "remove_product", arguments: { productId: id } });
    expect(removed.isError).toBeFalsy();
    const active = json(await mcp.callTool({ name: "list_products", arguments: {} }));
    expect(active.data).toEqual([]);

    // Every mutation is in the audit log under the API key actor.
    const actions = (
      await prisma.auditLog.findMany({ where: { actor: { startsWith: "api_key:" } } })
    ).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["product.create", "product.check_requested"]));
  });

  it("prices, history, best offer, savings, alerts, search and system tools return API data", async () => {
    const key = await makeApiKey(user, ["read"]);
    const tracked = await createTracked(user.headers, { thresholdPrice: "195.00" });
    await seedHistory(tracked);
    const mcp = await mcpClient(key.key);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = await mcp.callTool({ name, arguments: args });
      expect(r.isError, `${name}: ${JSON.stringify(r.content)}`).toBeFalsy();
      return json(r);
    };
    expect((await call("get_product_prices", { productId: tracked.id })).data).toHaveLength(2);
    expect(
      (await call("get_price_history", { productId: tracked.id, days: 365 })).points,
    ).toHaveLength(4);
    expect(
      (await call("get_best_offer", { productId: tracked.id, country: "BE" })).bestOffer,
    ).toMatchObject({ totalPrice: "200.00" });
    expect((await call("get_best_offer", { productId: tracked.id })).bestOffer).toMatchObject({
      totalPrice: "189.00",
      country: "DE",
    });
    expect((await call("get_savings_report")).totals).toMatchObject({ savings: "10.00" });
    expect((await call("get_active_alerts")).data).toEqual([]);
    expect(await call("get_search_status", { productId: tracked.id })).toHaveProperty(
      "recentSearches",
    );
    expect(await call("get_system_status")).toMatchObject({ products: { active: 1 } });
  });

  it("a read-only key cannot mutate; another user's product is not found", async () => {
    const readOnly = await makeApiKey(user, ["read"]);
    const mcp = await mcpClient(readOnly.key);
    const denied = await mcp.callTool({ name: "add_product", arguments: { name: "Nope product" } });
    expect(denied.isError).toBe(true);
    expect((denied.content as { text: string }[])[0]!.text).toContain("Geen toegang");

    const other = await makeUser("other");
    const theirs = await createTracked(other.headers);
    const r = await mcp.callTool({ name: "get_product", arguments: { productId: theirs.id } });
    expect(r.isError).toBe(true);
    expect((r.content as { text: string }[])[0]!.text).toContain("404");
  });

  it("enforces the 25-product limit through MCP", async () => {
    const key = await makeApiKey(user, ["read", "write"]);
    await prisma.userSettings.update({ where: { userId: user.id }, data: { productLimit: 1 } });
    const mcp = await mcpClient(key.key);
    expect(
      (await mcp.callTool({ name: "add_product", arguments: { name: "Eerste product" } })).isError,
    ).toBeFalsy();
    const second = await mcp.callTool({
      name: "add_product",
      arguments: { name: "Tweede product" },
    });
    expect(second.isError).toBe(true);
    expect((second.content as { text: string }[])[0]!.text).toContain("422");
  });

  it("update_notification_settings changes settings and channels", async () => {
    const key = await makeApiKey(user, ["read", "write"]);
    const mcp = await mcpClient(key.key);
    const r = json(
      await mcp.callTool({
        name: "update_notification_settings",
        arguments: { dailyReport: true, addEmail: "tweede@example.test" },
      }),
    );
    expect(r.dailyReport).toBe(true);
    expect((r.channels as { destination: string }[]).map((c) => c.destination).sort()).toEqual(
      [user.email.toLowerCase(), "tweede@example.test"].sort(),
    );
  });

  it("resources read through the API with the caller's key", async () => {
    const key = await makeApiKey(user, ["read"]);
    await createTracked();
    const mcp = await mcpClient(key.key);
    const res = await mcp.readResource({ uri: "pricewatch://products" });
    expect((res.contents[0] as { text: string }).text).toContain("Acme Blender 3000");
  });
});

describe("MCP Streamable HTTP against the real API", () => {
  let mcpServer: Server;
  let mcpUrl: string;

  beforeAll(async () => {
    mcpServer = createMcpHttpServer({
      api: new ApiClient({ baseUrl: apiUrl }),
      logger,
      allowedHosts: [],
      allowedOrigins: [],
      requireHttps: false,
      rateLimitMax: 100,
    });
    await new Promise<void>((r) => mcpServer.listen(0, "127.0.0.1", () => r()));
    mcpUrl = `http://127.0.0.1:${(mcpServer.address() as AddressInfo).port}/mcp`;
  });
  afterAll(() => new Promise<void>((r) => mcpServer.close(() => r())));

  it("authenticates real API keys, rejects sessions and revoked keys", async () => {
    const key = await makeApiKey(user, ["read", "write"]);
    await createTracked();
    const client = new Client({ name: "http-it", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(mcpUrl), {
        requestInit: { headers: { authorization: `Bearer ${key.key}` } },
      }),
    );
    const r = await client.callTool({ name: "list_products", arguments: {} });
    expect(JSON.stringify(r.content)).toContain("Acme Blender 3000");
    await client.close();

    const post = (auth: string) =>
      fetch(mcpUrl, {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
    expect((await post(`Bearer ${user.token}`)).status).toBe(401);
    const revoked = await makeApiKey(user, ["read"]);
    await prisma.apiKey.update({ where: { id: revoked.id }, data: { revokedAt: new Date() } });
    expect((await post(`Bearer ${revoked.key}`)).status).toBe(401);
  });
});
