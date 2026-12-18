import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createMcpServer, TOOL_NAMES } from "./server.js";
import { ApiClient } from "./services/api-client.js";

interface Call {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  auth: string | null;
}

const P = "11111111-1111-4111-8111-111111111111";
const C = "22222222-2222-4222-8222-222222222222";

/** Fake backend: records every request and answers from a route table. */
function fakeApi(routes: Record<string, unknown | ((call: Call) => [number, unknown])> = {}) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: URL, init: RequestInit) => {
    const call: Call = {
      method: init.method ?? "GET",
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: init.body ? JSON.parse(init.body as string) : undefined,
      auth: new Headers(init.headers).get("authorization"),
    };
    calls.push(call);
    const route = routes[`${call.method} ${call.path}`];
    const [status, body] =
      typeof route === "function"
        ? (route as (c: Call) => [number, unknown])(call)
        : route === undefined
          ? [200, { ok: true }]
          : [200, route];
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { api: new ApiClient({ baseUrl: "http://api", apiKey: "k", fetchImpl }), calls };
}

async function connect(api: ApiClient, logged: unknown[] = []) {
  const server = createMcpServer(api, { logMutation: (e) => logged.push(e) });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(serverT), client.connect(clientT)]);
  return client;
}

const text = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text;

describe("pricewatch-mcp tools", () => {
  it("exposes exactly the 16 documented tools and no shell/file/database tool", async () => {
    const { api } = fakeApi();
    const { tools } = await (await connect(api)).listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    expect(tools).toHaveLength(16);
    expect(tools.map((t) => t.name).join(" ")).not.toMatch(/shell|exec|sql|file|command/i);
    for (const t of tools) expect(t.description?.length).toBeGreaterThan(10);
  });

  // [tool, arguments, expected method, path, expected body/query subset]
  const cases: Array<[string, Record<string, unknown>, string, string, Record<string, unknown>?]> =
    [
      [
        "add_product",
        { name: "Sony WH-1000XM5", ean: "4548736132610", thresholdPrice: "299,5" },
        "POST",
        "/api/products",
        { body: { name: "Sony WH-1000XM5", ean: "4548736132610", thresholdPrice: "299.50" } },
      ],
      [
        "update_product",
        { productId: P, countries: ["BE", "NL"] },
        "PATCH",
        `/api/products/${P}`,
        { body: { countries: ["BE", "NL"] } },
      ],
      ["remove_product", { productId: P }, "DELETE", `/api/products/${P}`],
      [
        "list_products",
        { query: "sony", country: "BE" },
        "GET",
        "/api/products",
        { query: { active: "true", q: "sony", country: "BE", page: "1", pageSize: "25" } },
      ],
      ["get_product", { productId: P }, "GET", `/api/products/${P}`],
      ["search_product", { productId: P }, "POST", `/api/products/${P}/check`],
      [
        "get_search_status",
        { productId: P },
        "GET",
        "/api/search-status",
        { query: { productId: P, limit: "20" } },
      ],
      ["run_price_check", {}, "POST", "/api/checks"],
      ["run_price_check", { productId: P }, "POST", `/api/products/${P}/check`],
      [
        "get_product_prices",
        { productId: P, country: "DE", inStockOnly: true },
        "GET",
        `/api/products/${P}/offers`,
        { query: { country: "DE", inStock: "true", pageSize: "20" } },
      ],
      [
        "get_price_history",
        { productId: P, days: 30 },
        "GET",
        `/api/products/${P}/price-series`,
        { query: { days: "30" } },
      ],
      [
        "set_price_threshold",
        { productId: P, thresholdPrice: 249 },
        "POST",
        `/api/products/${P}/threshold`,
        { body: { type: "BELOW_THRESHOLD", thresholdPrice: "249.00", enabled: true } },
      ],
      [
        "set_price_threshold",
        { productId: P, type: "PERCENTAGE_DROP", percentage: 10 },
        "POST",
        `/api/products/${P}/threshold`,
        { body: { type: "PERCENTAGE_DROP", percentage: "10.00", enabled: true } },
      ],
      ["get_best_offer", { productId: P }, "GET", `/api/products/${P}`],
      [
        "get_active_alerts",
        {},
        "GET",
        "/api/alerts",
        { query: { active: "true", pageSize: "20" } },
      ],
      ["get_savings_report", { days: 7 }, "GET", "/api/reports/savings", { query: { days: "7" } }],
      ["get_system_status", {}, "GET", "/api/system/status"],
      ["update_notification_settings", {}, "GET", "/api/notifications/channels"],
    ];

  it.each(cases)("%s calls the API (%s)", async (tool, args, method, path, expected) => {
    const { api, calls } = fakeApi({
      [`GET /api/products/${P}`]: { id: P, name: "X", bestOffer: null, priceStats: null },
      "POST /api/products": { id: P, name: "Sony WH-1000XM5" },
      [`POST /api/products/${P}/check`]: { queued: true },
    });
    const result = await (await connect(api)).callTool({ name: tool, arguments: args });
    expect(result.isError, text(result)).toBeFalsy();
    const call = calls[0]!;
    expect(call.method).toBe(method);
    expect(call.path).toBe(path);
    expect(call.auth).toBe("Bearer k");
    if (expected?.body) expect(call.body).toEqual(expected.body);
    if (expected?.query) expect(call.query).toEqual(expected.query);
  });

  it("get_price_history in observations mode uses the history endpoint", async () => {
    const { api, calls } = fakeApi();
    await (
      await connect(api)
    ).callTool({
      name: "get_price_history",
      arguments: { productId: P, mode: "observations", country: "FR" },
    });
    expect(calls[0]!.path).toBe(`/api/products/${P}/history`);
    expect(calls[0]!.query).toMatchObject({ country: "FR", pageSize: "200" });
  });

  it("get_best_offer per country takes the cheapest trusted offer of that country", async () => {
    const { api, calls } = fakeApi({
      [`GET /api/products/${P}/offers`]: {
        data: [
          { id: "o1", totalPrice: "89.00", verified: true, shippingKnown: false, inStock: true },
          { id: "o2", totalPrice: "99.00", verified: true, shippingKnown: true, inStock: true },
        ],
      },
    });
    const r = await (
      await connect(api)
    ).callTool({ name: "get_best_offer", arguments: { productId: P, country: "NL" } });
    expect(calls[0]!.query).toMatchObject({ country: "NL" });
    const body = JSON.parse(text(r));
    expect(body.bestOffer.id).toBe("o2");
    expect(body.cheapestUnverified.id).toBe("o1");
  });

  it("update_notification_settings applies each change and logs the mutation", async () => {
    const { api, calls } = fakeApi({ "GET /api/settings": { dailyReport: true } });
    const logged: unknown[] = [];
    const r = await (
      await connect(api, logged)
    ).callTool({
      name: "update_notification_settings",
      arguments: {
        dailyReport: true,
        addEmail: "extra@example.be",
        channels: [{ id: C, enabled: false }],
        sendTest: true,
      },
    });
    expect(r.isError).toBeFalsy();
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "PATCH /api/settings",
      "POST /api/notifications/channels",
      `PATCH /api/notifications/channels/${C}`,
      "POST /api/notifications/test",
      "GET /api/settings",
      "GET /api/notifications/channels",
    ]);
    expect(calls[1]!.body).toEqual({ type: "EMAIL", destination: "extra@example.be" });
    expect(logged).toEqual([{ tool: "update_notification_settings", result: "ok" }]);
  });

  it("logs mutations with target and outcome, never payloads", async () => {
    const { api } = fakeApi({
      [`DELETE /api/products/${P}`]: () => [
        404,
        { error: { code: "NOT_FOUND", message: "Product niet gevonden" } },
      ],
    });
    const logged: unknown[] = [];
    const r = await (
      await connect(api, logged)
    ).callTool({ name: "remove_product", arguments: { productId: P } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Product niet gevonden");
    expect(logged).toEqual([{ tool: "remove_product", target: P, result: "error" }]);
  });

  it("rejects invalid input before calling the API", async () => {
    const { api, calls } = fakeApi();
    const client = await connect(api);
    const bad: Array<[string, Record<string, unknown>]> = [
      ["get_product", { productId: "../../etc/passwd" }],
      ["add_product", { name: "X" }],
      ["set_price_threshold", { productId: P, thresholdPrice: "12.345" }],
      ["list_products", { country: "US" }],
      ["update_notification_settings", { addEmail: "geen-mail" }],
    ];
    for (const [name, args] of bad) {
      const r = await client
        .callTool({ name, arguments: args })
        .catch((e: Error) => ({ isError: true, content: [{ text: e.message }] }));
      expect(r.isError, name).toBe(true);
    }
    // set_price_threshold without the value its type needs
    const r = await client.callTool({
      name: "set_price_threshold",
      arguments: { productId: P, type: "EQUALS_THRESHOLD" },
    });
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("maps unauthorized and forbidden API answers to clear tool errors", async () => {
    const unauthorized = fakeApi({
      "GET /api/products": () => [
        401,
        { error: { code: "UNAUTHORIZED", message: "Ongeldig token" } },
      ],
    });
    const r1 = await (
      await connect(unauthorized.api)
    ).callTool({ name: "list_products", arguments: {} });
    expect(r1.isError).toBe(true);
    expect(text(r1)).toContain("Niet geautoriseerd");

    const readOnly = fakeApi({
      "POST /api/checks": () => [
        403,
        { error: { code: "FORBIDDEN", message: "Scope 'write' vereist" } },
      ],
    });
    const r2 = await (
      await connect(readOnly.api)
    ).callTool({ name: "run_price_check", arguments: {} });
    expect(r2.isError).toBe(true);
    expect(text(r2)).toContain("Scope 'write' vereist");
  });

  it("reports an error when the API is unreachable", async () => {
    const failing = (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;
    const client = await connect(new ApiClient({ baseUrl: "http://api", fetchImpl: failing }));
    const result = await client.callTool({ name: "get_system_status", arguments: {} });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("niet bereikbaar");
  });
});

describe("pricewatch-mcp resources and prompts", () => {
  it("lists and reads the four resources through the API", async () => {
    const { api, calls } = fakeApi({ "GET /api/settings": { timezone: "Europe/Brussels" } });
    const client = await connect(api);
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual([
      "pricewatch://alerts",
      "pricewatch://products",
      "pricewatch://settings",
      "pricewatch://system",
    ]);
    const settings = await client.readResource({ uri: "pricewatch://settings" });
    expect((settings.contents[0] as { text: string }).text).toContain("Europe/Brussels");
    await client.readResource({ uri: "pricewatch://alerts" });
    expect(calls.map((c) => c.path)).toContain("/api/alerts");
    expect(calls.find((c) => c.path === "/api/alerts")!.query.active).toBe("true");
  });

  it("offers the three prompts", async () => {
    const { api } = fakeApi();
    const client = await connect(api);
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name).sort()).toEqual([
      "analyze_price_history",
      "daily_price_report",
      "find_best_price",
    ]);
    const p = await client.getPrompt({ name: "find_best_price", arguments: { productId: P } });
    expect(JSON.stringify(p.messages)).toContain(P);
    expect(JSON.stringify(p.messages)).toContain("onbekende verzending");
  });
});

describe("ApiClient", () => {
  it("sends the bearer token and only allows /api paths", async () => {
    const { api, calls } = fakeApi();
    await api.request("/api/products");
    expect(calls[0]!.auth).toBe("Bearer k");
    await expect(api.request("/etc/passwd")).rejects.toThrow();
    await expect(api.request("/api/../admin")).rejects.toThrow();
  });

  it("throws on non-2xx responses with the API message", async () => {
    const { api } = fakeApi({
      "GET /api/products": () => [409, { error: { code: "CONFLICT", message: "Bestaat al" } }],
    });
    await expect(api.request("/api/products")).rejects.toThrow("409: Bestaat al");
  });

  it("returns degraded health (503) instead of throwing", async () => {
    const { api } = fakeApi({ "GET /api/health": () => [503, { status: "degraded" }] });
    await expect(api.request("/api/health")).resolves.toEqual({ status: "degraded" });
  });
});
