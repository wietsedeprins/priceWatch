import { expect, request as playwrightRequest, test } from "@playwright/test";
import { state } from "./helpers.js";

const MCP_ACCEPT = "application/json, text/event-stream";

test("redirects HTTP to HTTPS", async () => {
  const http = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
  const res = await http.get("http://localhost/", { maxRedirects: 0 });
  expect([301, 302, 307, 308]).toContain(res.status());
  expect(res.headers()["location"]).toMatch(/^https:\/\/localhost\//);
  await http.dispose();
});

test("sends security headers and hides the server", async ({ request }) => {
  const res = await request.get("/login");
  expect(res.status()).toBe(200);
  const h = res.headers();
  expect(h["strict-transport-security"]).toContain("max-age=31536000");
  expect(h["x-content-type-options"]).toBe("nosniff");
  expect(h["x-frame-options"]).toBe("DENY");
  expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(h["permissions-policy"]).toContain("camera=()");
  expect(h["server"]).toBeUndefined();
  expect(h["x-powered-by"]).toBeUndefined();
});

test("never exposes the internal API and refuses cross-site or unlisted BFF calls", async ({
  request,
}) => {
  // /api/* of the backend is not routed publicly: only the web app's own handlers exist.
  expect((await request.get("/api/products")).status()).toBe(404);
  expect((await request.get("/api/health/live")).status()).toBe(404);
  // Unlisted proxy paths are refused before any authentication.
  expect((await request.get("/api/pw/auth/me")).status()).toBe(404);
  // A cross-site state change is refused (CSRF), even with JSON.
  const res = await request.post(`/api/pw/alerts/e2e00000-0000-4000-8000-000000000041/resolve`, {
    headers: { origin: "https://evil.example", "content-type": "application/json" },
    data: {},
  });
  expect(res.status()).toBe(403);
});

test("MCP over HTTPS: requires an API key, checks the origin and lists the 16 tools", async ({
  request,
}) => {
  const rpc = (method: string, id: number, params: Record<string, unknown> = {}) => ({
    jsonrpc: "2.0",
    id,
    method,
    params,
  });
  const init = rpc("initialize", 1, {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "e2e", version: "1.0.0" },
  });
  const post = (data: unknown, headers: Record<string, string> = {}) =>
    request.post("/mcp", {
      headers: { accept: MCP_ACCEPT, "content-type": "application/json", ...headers },
      data,
    });

  expect((await post(init)).status()).toBe(401);
  expect((await post(init, { authorization: "Bearer pwk_invalid" })).status()).toBe(401);
  const auth = { authorization: `Bearer ${state.mcpKey}` };
  expect((await post(init, { ...auth, origin: "https://evil.example" })).status()).toBe(403);

  const initRes = await post(init, auth);
  expect(initRes.status()).toBe(200);
  expect((await initRes.json()).result.serverInfo.name).toBeTruthy();
  const tools = await post(rpc("tools/list", 2), auth);
  expect(tools.status()).toBe(200);
  expect((await tools.json()).result.tools).toHaveLength(16);
});
