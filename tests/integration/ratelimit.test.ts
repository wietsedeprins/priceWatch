import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createRedisConnection } from "@pricewatch/shared";
import { makeApp, makeUser, prisma, resetDatabase } from "./helpers.js";
import { REDIS_URL } from "./setup.js";

const redis = createRedisConnection(REDIS_URL);

beforeEach(async () => {
  await resetDatabase();
  const keys = await redis.keys("pricewatch:ratelimit:*");
  if (keys.length) await redis.del(...keys);
});
afterAll(async () => {
  await redis.quit();
  await prisma.$disconnect();
});

describe("rate limiting", () => {
  it("limits login attempts per client", async () => {
    const app = await makeApp({ rateLimit: { max: 100, loginMax: 3, redis } });
    const attempt = () =>
      app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { email: "x@example.test", password: "wrong password" },
      });
    for (let i = 0; i < 3; i++) expect((await attempt()).statusCode).toBe(401);
    const blocked = await attempt();
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe("RATE_LIMITED");
    expect(blocked.headers["retry-after"]).toBeDefined();
    await app.close();
  });

  it("counts login attempts per visitor behind the web container, not for everyone together", async () => {
    const app = await makeApp({ rateLimit: { max: 100, loginMax: 2, redis } });
    const attempt = (ip: string, remoteAddress = "172.18.0.4") =>
      app.inject({
        method: "POST",
        url: "/api/auth/login",
        remoteAddress,
        headers: { "x-forwarded-for": ip },
        payload: { email: "x@example.test", password: "wrong password" },
      });
    expect((await attempt("203.0.113.1")).statusCode).toBe(401);
    expect((await attempt("203.0.113.1")).statusCode).toBe(401);
    expect((await attempt("203.0.113.1")).statusCode).toBe(429);
    // Another visitor (same web container) can still log in.
    expect((await attempt("203.0.113.2")).statusCode).toBe(401);
    // A public peer cannot escape its own limit by sending X-Forwarded-For.
    expect((await attempt("203.0.113.50", "198.51.100.7")).statusCode).toBe(401);
    expect((await attempt("203.0.113.51", "198.51.100.7")).statusCode).toBe(401);
    expect((await attempt("203.0.113.52", "198.51.100.7")).statusCode).toBe(429);
    await app.close();
  });

  it("limits regular requests and exempts health checks", async () => {
    const app = await makeApp({ rateLimit: { max: 2, loginMax: 10, redis } });
    const user = await makeUser();
    const get = () => app.inject({ method: "GET", url: "/api/products", headers: user.headers });
    expect((await get()).statusCode).toBe(200);
    expect((await get()).statusCode).toBe(200);
    expect((await get()).statusCode).toBe(429);
    for (let i = 0; i < 5; i++) {
      expect((await app.inject({ method: "GET", url: "/api/health/live" })).statusCode).toBe(200);
    }
    await app.close();
  });
});
