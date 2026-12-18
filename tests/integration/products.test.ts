import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { makeApp, makeUser, prisma, resetDatabase, seedOffers, type TestUser } from "./helpers.js";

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

const post = (payload: unknown, u: TestUser = user) =>
  app.inject({
    method: "POST",
    url: "/api/products",
    headers: u.headers,
    payload: payload as object,
  });

describe("POST /api/products", () => {
  it("creates a product with identifiers, defaults and a threshold", async () => {
    const res = await post({
      name: "Sony WH-1000XM6",
      brand: "Sony",
      model: "WH-1000XM6",
      ean: "4006-3813-33931",
      thresholdPrice: 299.9,
    });
    expect(res.statusCode).toBe(201);
    const p = res.json();
    expect(p).toMatchObject({
      name: "Sony WH-1000XM6",
      brand: "Sony",
      condition: "NEW",
      active: true,
      frequency: "DAILY",
      countries: ["BE", "NL", "DE", "FR"],
      identifiers: [{ type: "EAN", value: "4006381333931" }],
      rules: [
        { type: "BELOW_THRESHOLD", thresholdPrice: "299.90", percentage: null, enabled: true },
      ],
    });
    const audit = await prisma.auditLog.findFirst({
      where: { action: "product.create", entityId: p.id },
    });
    expect(audit?.actor).toMatch(/^session:/);
  });

  it.each([
    [{ name: "X" }, "name too short"],
    [{ name: "Valid name", ean: "4006381333932" }, "bad EAN check digit"],
    [{ name: "Valid name", thresholdPrice: -5 }, "negative threshold"],
    [{ name: "Valid name", thresholdPrice: "12.345" }, "3 decimals"],
    [{ name: "Valid name", countries: ["US"] }, "unsupported country"],
    [{ name: "Valid name", countries: [] }, "no countries"],
    [{ name: "Valid name", unexpected: true }, "unknown field"],
    [{ name: "Valid name", imageUrl: "javascript:alert(1)" }, "non-http image url"],
  ] as [Record<string, unknown>, string][])("rejects %j (%s)", async (payload) => {
    const res = await post(payload);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
  });

  it("reuses the catalogue product when another user adds the same EAN", async () => {
    const other = await makeUser("other");
    const a = (await post({ name: "Product A", ean: "4006381333931" })).json();
    const b = await post({ name: "Different name", ean: "4006381333931" }, other);
    expect(b.statusCode).toBe(201);
    expect(b.json().productId).toBe(a.productId);
    expect(b.json().name).toBe("Product A");
    expect(await prisma.product.count()).toBe(1);
  });

  it("returns 409 when the user already tracks the product", async () => {
    const first = (await post({ name: "Product A", ean: "4006381333931" })).json();
    const dup = await post({ name: "Product A", ean: "4006381333931" });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.details).toEqual({ trackedProductId: first.id, active: true });
  });

  it("returns 409 when EAN and MPN belong to different products", async () => {
    await post({ name: "Product A", ean: "4006381333931" });
    await post({ name: "Product B", mpn: "ABC-123" });
    const res = await post({ name: "Mixed", ean: "4006381333931", mpn: "ABC-123" });
    expect(res.statusCode).toBe(409);
  });
});

describe("GET /api/products", () => {
  it("lists with pagination, filtering and search", async () => {
    for (const name of ["Alpha phone", "Beta laptop", "Gamma phone"]) await post({ name });
    const second = (
      await app.inject({
        method: "GET",
        url: "/api/products?pageSize=2&page=2",
        headers: user.headers,
      })
    ).json();
    expect(second.pagination).toEqual({ page: 2, pageSize: 2, total: 3, totalPages: 2 });
    expect(second.data).toHaveLength(1);

    const phones = (
      await app.inject({ method: "GET", url: "/api/products?q=PHONE", headers: user.headers })
    ).json();
    expect(phones.data.map((p: { name: string }) => p.name).sort()).toEqual([
      "Alpha phone",
      "Gamma phone",
    ]);

    const beta = phones.data[0];
    await app.inject({ method: "DELETE", url: `/api/products/${beta.id}`, headers: user.headers });
    const active = (
      await app.inject({ method: "GET", url: "/api/products?active=true", headers: user.headers })
    ).json();
    expect(active.pagination.total).toBe(2);
  });

  it("rejects invalid query parameters", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/products?pageSize=1000",
      headers: user.headers,
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("GET/PATCH/DELETE /api/products/:id", () => {
  it("returns details with the best offer in the user's countries", async () => {
    const p = (await post({ name: "Speaker", countries: ["BE", "NL"] })).json();
    await seedOffers(p.productId);
    const res = await app.inject({
      method: "GET",
      url: `/api/products/${p.id}`,
      headers: user.headers,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().offerCount).toBe(2);
    expect(res.json().bestOffer).toMatchObject({
      totalPrice: "179.00",
      shippingKnown: false,
      country: "NL",
    });
    // The verified best offer never has unknown shipping.
    expect(res.json().bestVerifiedOffer).toMatchObject({
      totalPrice: "194.94",
      shippingKnown: true,
      verified: true,
    });

    await app.inject({
      method: "PATCH",
      url: `/api/products/${p.id}`,
      headers: user.headers,
      payload: { countries: ["BE"] },
    });
    const be = (
      await app.inject({ method: "GET", url: `/api/products/${p.id}`, headers: user.headers })
    ).json();
    expect(be.bestOffer).toMatchObject({
      totalPrice: "194.94",
      shippingCost: "4.95",
      shippingKnown: true,
      verified: true,
    });
  });

  it("returns 404 for unknown ids and 400 for invalid ids", async () => {
    const unknown = await app.inject({
      method: "GET",
      url: "/api/products/8b0f5f0e-3c3a-4f7e-9d47-6a1f4d1f2c3b",
      headers: user.headers,
    });
    expect(unknown.statusCode).toBe(404);
    const invalid = await app.inject({
      method: "GET",
      url: "/api/products/not-a-uuid",
      headers: user.headers,
    });
    expect(invalid.statusCode).toBe(400);
  });

  it("updates catalogue fields and tracking settings", async () => {
    const p = (await post({ name: "Old name" })).json();
    const res = await app.inject({
      method: "PATCH",
      url: `/api/products/${p.id}`,
      headers: user.headers,
      payload: { name: "New name", brand: "", frequency: "MANUAL", countries: ["DE", "DE"] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      name: "New name",
      brand: null,
      frequency: "MANUAL",
      countries: ["DE"],
    });
    const empty = await app.inject({
      method: "PATCH",
      url: `/api/products/${p.id}`,
      headers: user.headers,
      payload: {},
    });
    expect(empty.statusCode).toBe(400);
  });

  it("refuses to edit catalogue data shared with another user", async () => {
    const other = await makeUser("other");
    const p = (await post({ name: "Shared", ean: "4006381333931" })).json();
    await post({ name: "Shared", ean: "4006381333931" }, other);
    const res = await app.inject({
      method: "PATCH",
      url: `/api/products/${p.id}`,
      headers: user.headers,
      payload: { name: "Mine now" },
    });
    expect(res.statusCode).toBe(409);
    // Tracking settings stay editable.
    const ok = await app.inject({
      method: "PATCH",
      url: `/api/products/${p.id}`,
      headers: user.headers,
      payload: { frequency: "MANUAL" },
    });
    expect(ok.statusCode).toBe(200);
  });

  it("deactivates idempotently and keeps the data", async () => {
    const p = (await post({ name: "To remove", thresholdPrice: 10 })).json();
    const del1 = await app.inject({
      method: "DELETE",
      url: `/api/products/${p.id}`,
      headers: user.headers,
    });
    const del2 = await app.inject({
      method: "DELETE",
      url: `/api/products/${p.id}`,
      headers: user.headers,
    });
    expect(del1.statusCode).toBe(200);
    expect(del2.statusCode).toBe(200);
    expect(del1.json().active).toBe(false);
    expect(await prisma.auditLog.count({ where: { action: "product.deactivate" } })).toBe(1);
    expect(await prisma.priceRule.count()).toBe(1);
    const reactivated = await app.inject({
      method: "PATCH",
      url: `/api/products/${p.id}`,
      headers: user.headers,
      payload: { active: true },
    });
    expect(reactivated.json().active).toBe(true);
  });
});

describe("POST /api/products/:id/threshold", () => {
  it("sets, updates and shorthand-sets rules", async () => {
    const p = (await post({ name: "Camera" })).json();
    const url = `/api/products/${p.id}/threshold`;
    const short = await app.inject({
      method: "POST",
      url,
      headers: user.headers,
      payload: { thresholdPrice: "100" },
    });
    expect(short.statusCode).toBe(200);
    expect(short.json()).toMatchObject({ type: "BELOW_THRESHOLD", thresholdPrice: "100.00" });

    const update = await app.inject({
      method: "POST",
      url,
      headers: user.headers,
      payload: { type: "BELOW_THRESHOLD", thresholdPrice: 89.5 },
    });
    expect(update.json()).toMatchObject({ id: short.json().id, thresholdPrice: "89.50" });

    const pct = await app.inject({
      method: "POST",
      url,
      headers: user.headers,
      payload: { type: "PERCENTAGE_DROP", percentage: 15 },
    });
    expect(pct.json()).toMatchObject({
      type: "PERCENTAGE_DROP",
      percentage: "15.00",
      thresholdPrice: null,
    });

    const low = await app.inject({
      method: "POST",
      url,
      headers: user.headers,
      payload: { type: "NEW_LOWEST_PRICE", enabled: false },
    });
    expect(low.json()).toMatchObject({ enabled: false });

    const detail = (
      await app.inject({ method: "GET", url: `/api/products/${p.id}`, headers: user.headers })
    ).json();
    expect(detail.rules.map((r: { type: string }) => r.type)).toEqual([
      "BELOW_THRESHOLD",
      "PERCENTAGE_DROP",
      "NEW_LOWEST_PRICE",
    ]);
  });

  it.each([
    [{ type: "BELOW_THRESHOLD" }],
    [{ type: "PERCENTAGE_DROP", percentage: 0 }],
    [{ type: "PERCENTAGE_DROP", percentage: 101 }],
    [{ type: "NEW_OFFER", thresholdPrice: 10 }],
    [{ type: "UNKNOWN" }],
    [{ thresholdPrice: 0 }],
  ])("rejects %j", async (payload) => {
    const p = (await post({ name: "Camera" })).json();
    const res = await app.inject({
      method: "POST",
      url: `/api/products/${p.id}/threshold`,
      headers: user.headers,
      payload,
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("offers and history", () => {
  it("lists offers cheapest first with filters, prices as strings", async () => {
    const p = (await post({ name: "Speaker" })).json();
    await seedOffers(p.productId);
    const all = (
      await app.inject({
        method: "GET",
        url: `/api/products/${p.id}/offers`,
        headers: user.headers,
      })
    ).json();
    expect(all.data.map((o: { totalPrice: string }) => o.totalPrice)).toEqual(["179.00", "194.94"]);
    expect(all.data[0]).toMatchObject({
      shippingCost: null,
      shippingKnown: false,
      inStock: false,
      retailer: { name: "Winkel NL" },
    });

    const be = (
      await app.inject({
        method: "GET",
        url: `/api/products/${p.id}/offers?country=BE&inStock=true`,
        headers: user.headers,
      })
    ).json();
    expect(be.data).toHaveLength(1);
    expect(be.data[0]).toMatchObject({ country: "BE", matchScore: "100.00" });
  });

  it("returns price history newest first with date and country filters", async () => {
    const p = (await post({ name: "Speaker" })).json();
    await seedOffers(p.productId);
    const all = (
      await app.inject({
        method: "GET",
        url: `/api/products/${p.id}/history`,
        headers: user.headers,
      })
    ).json();
    expect(all.pagination.total).toBe(3);
    expect(all.data[0].observedAt >= all.data[2].observedAt).toBe(true);
    expect(typeof all.data[0].id).toBe("string");

    const range = (
      await app.inject({
        method: "GET",
        url: `/api/products/${p.id}/history?country=BE&from=2026-12-05T00:00:00Z&to=2026-12-31T00:00:00Z`,
        headers: user.headers,
      })
    ).json();
    expect(range.data).toHaveLength(1);
    expect(range.data[0]).toMatchObject({ totalPrice: "194.94", country: "BE" });
  });
});

describe("alerts and settings", () => {
  it("lists only the user's alerts with filters", async () => {
    const p = (await post({ name: "Speaker" })).json();
    const { cheap } = await seedOffers(p.productId);
    await prisma.alert.createMany({
      data: [
        {
          trackedProductId: p.id,
          offerId: cheap.id,
          ruleType: "BELOW_THRESHOLD",
          observedPrice: "194.94",
          thresholdPrice: "199.00",
          dedupeKey: "a1",
          status: "SENT",
        },
        { trackedProductId: p.id, ruleType: "NEW_OFFER", observedPrice: "179.00", dedupeKey: "a2" },
      ],
    });
    const all = (
      await app.inject({ method: "GET", url: "/api/alerts", headers: user.headers })
    ).json();
    expect(all.pagination.total).toBe(2);
    const sent = (
      await app.inject({ method: "GET", url: "/api/alerts?status=SENT", headers: user.headers })
    ).json();
    expect(sent.data).toEqual([
      expect.objectContaining({
        productName: "Speaker",
        observedPrice: "194.94",
        thresholdPrice: "199.00",
        offer: expect.objectContaining({ retailer: "Shop BE" }),
      }),
    ]);
  });

  it("reads and updates settings with validation", async () => {
    const get = (
      await app.inject({ method: "GET", url: "/api/settings", headers: user.headers })
    ).json();
    expect(get).toMatchObject({
      timezone: "Europe/Brussels",
      locale: "nl-BE",
      currency: "EUR",
      dailyCheckTime: "07:00",
      productLimit: 25,
      activeProducts: 0,
    });

    const patch = await app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: user.headers,
      payload: { dailyCheckTime: "06:30", locale: "fr-BE", name: "Wietse" },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json()).toMatchObject({
      dailyCheckTime: "06:30",
      locale: "fr-BE",
      name: "Wietse",
    });

    for (const payload of [
      { timezone: "Mars/Olympus" },
      { dailyCheckTime: "25:00" },
      { currency: "USD" },
      { productLimit: 100 },
      {},
    ]) {
      const res = await app.inject({
        method: "PATCH",
        url: "/api/settings",
        headers: user.headers,
        payload,
      });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
  });
});
