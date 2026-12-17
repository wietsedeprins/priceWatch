import { afterEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { runHealthChecks, startHealthServer } from "./health-server.js";
import { checkRedis, withTimeout } from "./redis.js";

let server: Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

describe("runHealthChecks", () => {
  it("reports ok when all checks pass", async () => {
    const r = await runHealthChecks("svc", { a: async () => true });
    expect(r).toMatchObject({ status: "ok", checks: { a: "up" } });
  });

  it("reports degraded when a check fails or throws", async () => {
    const r = await runHealthChecks("svc", {
      a: async () => false,
      b: async () => {
        throw new Error("boom");
      },
    });
    expect(r).toMatchObject({ status: "degraded", checks: { a: "down", b: "down" } });
  });
});

describe("startHealthServer", () => {
  it("serves live and health endpoints", async () => {
    let healthy = true;
    server = startHealthServer({
      service: "svc",
      port: 0,
      host: "127.0.0.1",
      checks: { dep: async () => healthy },
    });
    await new Promise((r) => server!.once("listening", r));
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    expect((await fetch(`${base}/health/live`)).status).toBe(200);
    expect((await fetch(`${base}/health`)).status).toBe(200);
    healthy = false;
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ status: "degraded" });
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });
});

describe("checkRedis", () => {
  it("returns true on PONG and false on errors or timeouts", async () => {
    expect(await checkRedis({ ping: async () => "PONG" })).toBe(true);
    expect(await checkRedis({ ping: async () => Promise.reject(new Error("down")) })).toBe(false);
    expect(await checkRedis({ ping: () => new Promise<"PONG">(() => {}) }, 10)).toBe(false);
  });

  it("withTimeout resolves fast promises", async () => {
    await expect(withTimeout(Promise.resolve(1), 100)).resolves.toBe(1);
  });
});
