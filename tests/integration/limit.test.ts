import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LimitExceededError } from "@pricewatch/shared";
import { mapDatabaseError } from "../../apps/api/src/lib/prisma-errors.js";
import { makeApiKey, makeApp, makeUser, prisma, resetDatabase, type TestUser } from "./helpers.js";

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

const create = (name: string, headers = user.headers) =>
  app.inject({ method: "POST", url: "/api/products", headers, payload: { name } });

async function fill(n: number) {
  for (let i = 0; i < n; i++) expect((await create(`Product ${i}`)).statusCode).toBe(201);
}

describe("25 active products limit", () => {
  it("rejects the 26th active product with 422", async () => {
    await fill(25);
    const res = await create("Product 26");
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toMatchObject({
      code: "LIMIT_EXCEEDED",
      details: { limit: 25, active: 25 },
    });
    expect(await prisma.trackedProduct.count({ where: { userId: user.id } })).toBe(25);
  });

  it("applies to API keys (MCP) as well", async () => {
    await fill(25);
    const key = await makeApiKey(user, ["read", "write"]);
    expect((await create("Via MCP", key.headers)).statusCode).toBe(422);
  });

  it("frees a slot on deactivation and blocks re-activation when full", async () => {
    await fill(25);
    const first = (
      await app.inject({ method: "GET", url: "/api/products?pageSize=1", headers: user.headers })
    ).json().data[0];
    await app.inject({ method: "DELETE", url: `/api/products/${first.id}`, headers: user.headers });
    expect((await create("Replacement")).statusCode).toBe(201);

    const reactivate = await app.inject({
      method: "PATCH",
      url: `/api/products/${first.id}`,
      headers: user.headers,
      payload: { active: true },
    });
    expect(reactivate.statusCode).toBe(422);
  });

  it("holds under concurrent requests", async () => {
    await fill(22);
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => create(`Concurrent ${i}`)),
    );
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 201)).toHaveLength(3);
    expect(codes.filter((c) => c === 422)).toHaveLength(5);
    expect(await prisma.trackedProduct.count({ where: { userId: user.id, active: true } })).toBe(
      25,
    );
  });

  it("is per user", async () => {
    await fill(25);
    const other = await makeUser("other");
    expect((await create("Other user's product", other.headers)).statusCode).toBe(201);
  });

  it("maps the real database trigger error to a 422 LIMIT_EXCEEDED", async () => {
    await fill(1);
    await prisma.userSettings.update({ where: { userId: user.id }, data: { productLimit: 1 } });
    const product = await prisma.product.create({ data: { name: "Direct insert" } });
    // Bypass the API entirely: only the trigger stands in the way.
    const dbError = await prisma.trackedProduct
      .create({ data: { userId: user.id, productId: product.id } })
      .then(
        () => null,
        (err: unknown) => err,
      );
    expect(dbError).toBeInstanceOf(Error);
    const mapped = mapDatabaseError(dbError);
    expect(mapped).toBeInstanceOf(LimitExceededError);
    expect(mapped?.statusCode).toBe(422);
  });
});
