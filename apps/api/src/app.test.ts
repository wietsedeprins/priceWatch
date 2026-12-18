import { AppError, LimitExceededError } from "@pricewatch/shared";
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildApp } from "./app.js";

const logger = pino({ level: "silent" });

async function makeApp(checks = { database: async () => true, redis: async () => true }) {
  const app = await buildApp({ logger, checks });
  app.get("/test/app-error", async () => {
    throw new LimitExceededError("Max 25 producten", { limit: 25 });
  });
  app.get("/test/zod-error", async () => z.object({ a: z.string() }).parse({}));
  app.get("/test/crash", async () => {
    throw new Error("database password=secret leaked");
  });
  app.get("/test/server-app-error", async () => {
    throw new AppError("upstream", 502, "UPSTREAM");
  });
  return app;
}

describe("health endpoints", () => {
  it("returns 200 when all dependencies are up", async () => {
    const app = await makeApp();
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: "ok",
      service: "api",
      checks: { database: "up", redis: "up" },
    });
    expect(res.headers["x-request-id"]).toBeTruthy();
  });

  it("returns 503 when a dependency is down", async () => {
    const app = await makeApp({ database: async () => false, redis: async () => true });
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ status: "degraded", checks: { database: "down" } });
  });

  it("liveness does not depend on dependencies", async () => {
    const app = await makeApp({ database: async () => false, redis: async () => false });
    const res = await app.inject({ method: "GET", url: "/api/health/live" });
    expect(res.statusCode).toBe(200);
  });
});

describe("error handling", () => {
  it("maps AppError to its status and code", async () => {
    const res = await (await makeApp()).inject({ method: "GET", url: "/test/app-error" });
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toMatchObject({ code: "LIMIT_EXCEEDED", details: { limit: 25 } });
  });

  it("maps ZodError to 400", async () => {
    const res = await (await makeApp()).inject({ method: "GET", url: "/test/zod-error" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    expect(res.json().error.details[0].path).toBe("a");
  });

  it("hides internals of unexpected errors", async () => {
    const res = await (await makeApp()).inject({ method: "GET", url: "/test/crash" });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain("secret");
    expect(res.json().error.code).toBe("INTERNAL_ERROR");
  });

  it("passes through 5xx AppErrors", async () => {
    const res = await (await makeApp()).inject({ method: "GET", url: "/test/server-app-error" });
    expect(res.statusCode).toBe(502);
  });

  it("returns JSON 404 for unknown routes", async () => {
    const res = await (await makeApp()).inject({ method: "GET", url: "/nope" });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("NOT_FOUND");
  });

  it("returns 400 for malformed JSON bodies", async () => {
    const app = await makeApp();
    app.post("/test/body", async (req) => req.body);
    const res = await app.inject({
      method: "POST",
      url: "/test/body",
      headers: { "content-type": "application/json" },
      payload: "{bad",
    });
    expect(res.statusCode).toBe(400);
  });

  it("propagates a safe incoming request id", async () => {
    const res = await (
      await makeApp()
    ).inject({
      method: "GET",
      url: "/api/health/live",
      headers: { "x-request-id": "abc-123" },
    });
    expect(res.headers["x-request-id"]).toBe("abc-123");
  });
});

describe("client address behind the web container", () => {
  async function ipApp(trustProxy?: string | boolean) {
    const app = await buildApp({
      logger,
      checks: {},
      ...(trustProxy === undefined ? {} : { trustProxy }),
    });
    app.get("/test/ip", async (req) => ({ ip: req.ip }));
    return app;
  }

  it("uses X-Forwarded-For from a private-network peer (web container)", async () => {
    const app = await ipApp();
    for (const remoteAddress of ["127.0.0.1", "172.18.0.5", "10.1.2.3"]) {
      const res = await app.inject({
        method: "GET",
        url: "/test/ip",
        remoteAddress,
        headers: { "x-forwarded-for": "203.0.113.9" },
      });
      expect(res.json().ip).toBe("203.0.113.9");
    }
  });

  it("ignores X-Forwarded-For from a public peer (no spoofing)", async () => {
    const res = await (
      await ipApp()
    ).inject({
      method: "GET",
      url: "/test/ip",
      remoteAddress: "198.51.100.20",
      headers: { "x-forwarded-for": "203.0.113.9" },
    });
    expect(res.json().ip).toBe("198.51.100.20");
  });

  it("can trust nothing at all", async () => {
    const res = await (
      await ipApp(false)
    ).inject({
      method: "GET",
      url: "/test/ip",
      remoteAddress: "127.0.0.1",
      headers: { "x-forwarded-for": "203.0.113.9" },
    });
    expect(res.json().ip).toBe("127.0.0.1");
  });
});
