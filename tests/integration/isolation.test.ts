import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { makeApp, makeUser, prisma, resetDatabase, seedOffers, type TestUser } from "./helpers.js";

let app: FastifyInstance;
let alice: TestUser;
let bob: TestUser;
let aliceProduct: { id: string; productId: string };

beforeAll(async () => {
  app = await makeApp();
});
beforeEach(async () => {
  await resetDatabase();
  alice = await makeUser("alice");
  bob = await makeUser("bob");
  aliceProduct = (
    await app.inject({
      method: "POST",
      url: "/api/products",
      headers: alice.headers,
      payload: { name: "Alice's product", thresholdPrice: 50 },
    })
  ).json();
  await seedOffers(aliceProduct.productId);
  await prisma.alert.create({
    data: {
      trackedProductId: aliceProduct.id,
      ruleType: "BELOW_THRESHOLD",
      observedPrice: "40",
      dedupeKey: "alice-1",
    },
  });
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe("user data isolation", () => {
  it("hides other users' products from lists", async () => {
    const list = (
      await app.inject({ method: "GET", url: "/api/products", headers: bob.headers })
    ).json();
    expect(list.pagination.total).toBe(0);
    const alerts = (
      await app.inject({ method: "GET", url: "/api/alerts", headers: bob.headers })
    ).json();
    expect(alerts.pagination.total).toBe(0);
    const filtered = (
      await app.inject({
        method: "GET",
        url: `/api/alerts?productId=${aliceProduct.id}`,
        headers: bob.headers,
      })
    ).json();
    expect(filtered.pagination.total).toBe(0);
  });

  it.each([
    ["GET", ""],
    ["GET", "/history"],
    ["GET", "/offers"],
    ["PATCH", ""],
    ["DELETE", ""],
    ["POST", "/threshold"],
  ])("returns 404 for %s /api/products/:id%s of another user", async (method, suffix) => {
    const payload =
      method === "PATCH"
        ? { frequency: "MANUAL" }
        : method === "POST"
          ? { thresholdPrice: 1 }
          : undefined;
    const res = await app.inject({
      method: method as "GET",
      url: `/api/products/${aliceProduct.id}${suffix}`,
      headers: bob.headers,
      ...(payload ? { payload } : {}),
    });
    expect(res.statusCode).toBe(404);
  });

  it("leaves the other user's data untouched after attempted writes", async () => {
    await app.inject({
      method: "DELETE",
      url: `/api/products/${aliceProduct.id}`,
      headers: bob.headers,
    });
    await app.inject({
      method: "POST",
      url: `/api/products/${aliceProduct.id}/threshold`,
      headers: bob.headers,
      payload: { thresholdPrice: 1 },
    });
    const tracked = await prisma.trackedProduct.findUniqueOrThrow({
      where: { id: aliceProduct.id },
      include: { priceRules: true },
    });
    expect(tracked.active).toBe(true);
    expect(tracked.priceRules.map((r) => r.thresholdPrice?.toFixed(2))).toEqual(["50.00"]);
  });

  it("keeps settings per user", async () => {
    await app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: alice.headers,
      payload: { dailyCheckTime: "05:00" },
    });
    const bobs = (
      await app.inject({ method: "GET", url: "/api/settings", headers: bob.headers })
    ).json();
    expect(bobs.dailyCheckTime).toBe("07:00");
    expect(bobs.email).toBe(bob.email);
  });
});
