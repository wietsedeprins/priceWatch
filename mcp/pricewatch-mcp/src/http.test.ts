import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createLogger } from "@pricewatch/shared";
import { afterEach, describe, expect, it } from "vitest";
import { Authenticator, RateLimiter } from "./auth/authenticate.js";
import { createMcpHttpServer, type McpHttpOptions } from "./http.js";
import { ApiClient } from "./services/api-client.js";

const VALID = `pwk_${"a".repeat(43)}`;
const OTHER = `pwk_${"b".repeat(43)}`;
const REVOKED = `pwk_${"r".repeat(43)}`;
const SESSION = `pws_${"s".repeat(43)}`;

/** Fake backend: knows two API keys (two users) and one session token. */
function fakeBackend() {
  const seen: Array<{ path: string; auth: string | null }> = [];
  const fetchImpl = (async (url: URL, init: RequestInit) => {
    const auth = new Headers(init.headers).get("authorization");
    seen.push({ path: url.pathname, auth });
    const users: Record<string, { id: string; kind: string }> = {
      [`Bearer ${VALID}`]: { id: "user-1", kind: "api_key" },
      [`Bearer ${OTHER}`]: { id: "user-2", kind: "api_key" },
      [`Bearer ${SESSION}`]: { id: "user-1", kind: "session" },
    };
    const user = auth ? users[auth] : undefined;
    if (!user)
      return new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "x" } }), {
        status: 401,
      });
    if (url.pathname === "/api/auth/me") {
      return Response.json({ id: user.id, auth: { kind: user.kind, scopes: ["read", "write"] } });
    }
    return Response.json({ data: [{ owner: user.id }], pagination: { total: 1 } });
  }) as unknown as typeof fetch;
  return { api: new ApiClient({ baseUrl: "http://api", fetchImpl }), seen };
}

let server: Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

async function start(overrides: Partial<McpHttpOptions> = {}) {
  const backend = fakeBackend();
  server = createMcpHttpServer({
    api: backend.api,
    logger: createLogger({ service: "mcp-test", level: "silent" }),
    allowedHosts: [],
    allowedOrigins: ["https://prijzen.example.be"],
    requireHttps: false,
    rateLimitMax: 100,
    ...overrides,
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, backend, port };
}

const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "t", version: "1" },
  },
};

function post(url: string, headers: Record<string, string>, body: unknown = initialize) {
  return fetch(`${url}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function sdkClient(url: string, key: string) {
  const client = new Client({ name: "http-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${key}` } },
    }),
  );
  return client;
}

describe("Streamable HTTP transport", () => {
  it("serves all tools to an authenticated SDK client and uses the caller's own key", async () => {
    const { url, backend } = await start();
    const client = await sdkClient(url, VALID);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(16);
    const result = await client.callTool({ name: "list_products", arguments: {} });
    expect(JSON.stringify(result.content)).toContain("user-1");
    expect(
      backend.seen
        .filter((s) => s.path === "/api/products")
        .every((s) => s.auth === `Bearer ${VALID}`),
    ).toBe(true);
    await client.close();
  });

  it("isolates users: each key only reaches its own data", async () => {
    const { url } = await start();
    const one = await sdkClient(url, VALID);
    const two = await sdkClient(url, OTHER);
    expect(
      JSON.stringify((await one.callTool({ name: "list_products", arguments: {} })).content),
    ).toContain("user-1");
    expect(
      JSON.stringify((await two.callTool({ name: "list_products", arguments: {} })).content),
    ).toContain("user-2");
    await Promise.all([one.close(), two.close()]);
  });

  it("refuses requests without, with malformed, revoked or session credentials (401)", async () => {
    const { url } = await start();
    const attempts: Record<string, string>[] = [
      {},
      { authorization: "Bearer nonsense" },
      { authorization: `Bearer ${REVOKED}` },
      { authorization: `Bearer ${SESSION}` },
      { authorization: `Basic ${VALID}` },
    ];
    for (const headers of attempts) {
      const res = await post(url, headers);
      expect(res.status, JSON.stringify(headers)).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain("Bearer");
    }
  });

  it("validates Host and Origin (DNS rebinding / cross-site)", async () => {
    const { url } = await start();
    expect(
      (await post(url, { authorization: `Bearer ${VALID}`, origin: "https://evil.example" }))
        .status,
    ).toBe(403);
    expect(
      (await post(url, { authorization: `Bearer ${VALID}`, origin: "https://prijzen.example.be" }))
        .status,
    ).toBe(200);
    // Host check: only the public host name is accepted.
    await new Promise<void>((r) => server!.close(() => r()));
    const other = await start({ allowedHosts: ["prijzen.example.be"] });
    expect((await post(other.url, { authorization: `Bearer ${VALID}` })).status).toBe(403);
  });

  it("requires HTTPS behind the proxy when configured", async () => {
    const { url } = await start({ requireHttps: true });
    expect((await post(url, { authorization: `Bearer ${VALID}` })).status).toBe(403);
    expect(
      (await post(url, { authorization: `Bearer ${VALID}`, "x-forwarded-proto": "https" })).status,
    ).toBe(200);
  });

  it("rate limits per API key (429 with Retry-After)", async () => {
    const { url } = await start({ rateLimitMax: 2 });
    const auth = { authorization: `Bearer ${VALID}` };
    expect((await post(url, auth)).status).toBe(200);
    expect((await post(url, auth)).status).toBe(200);
    const limited = await post(url, auth);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    // Another key has its own budget.
    expect((await post(url, { authorization: `Bearer ${OTHER}` })).status).toBe(200);
  });

  it("rejects invalid JSON, large bodies and non-POST methods", async () => {
    const { url } = await start({ maxBodyBytes: 2048 });
    const auth = { authorization: `Bearer ${VALID}` };
    expect((await post(url, auth, "{not json")).status).toBe(400);
    expect((await post(url, auth, JSON.stringify({ x: "y".repeat(5000) }))).status).toBe(413);
    expect((await fetch(`${url}/mcp`, { headers: auth })).status).toBe(405);
  });

  it("serves health endpoints without authentication and 404 elsewhere", async () => {
    const { url } = await start({ checks: { api: async () => true } });
    expect((await fetch(`${url}/health/live`)).status).toBe(200);
    expect(await (await fetch(`${url}/health`)).json()).toMatchObject({ status: "ok" });
    expect((await fetch(`${url}/admin`)).status).toBe(404);
  });
});

describe("Authenticator and RateLimiter", () => {
  it("caches verified keys briefly and re-checks after expiry", async () => {
    const { api, seen } = fakeBackend();
    let now = 0;
    const auth = new Authenticator(api, 1000, () => now);
    const req = { headers: { authorization: `Bearer ${VALID}` } } as never;
    await auth.authenticate(req);
    await auth.authenticate(req);
    expect(seen.filter((s) => s.path === "/api/auth/me")).toHaveLength(1);
    now = 1001;
    await auth.authenticate(req);
    expect(seen.filter((s) => s.path === "/api/auth/me")).toHaveLength(2);
  });

  it("opens a new window after the interval", () => {
    let now = 0;
    const rl = new RateLimiter(1, 60_000, () => now);
    expect(rl.hit("k")).toBeNull();
    expect(rl.hit("k")).toBe(60);
    now = 60_000;
    expect(rl.hit("k")).toBeNull();
  });
});
