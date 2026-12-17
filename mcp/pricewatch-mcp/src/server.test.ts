import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createMcpServer } from "./server.js";
import { ApiClient } from "./services/api-client.js";

function fakeFetch(status: number, body: unknown): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}

async function connect(api: ApiClient) {
  const server = createMcpServer(api);
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(serverT), client.connect(clientT)]);
  return client;
}

describe("pricewatch-mcp", () => {
  it("lists the get_system_status tool", async () => {
    const client = await connect(
      new ApiClient({ baseUrl: "http://api", fetchImpl: fakeFetch(200, {}) }),
    );
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["get_system_status"]);
  });

  it("returns the API health report", async () => {
    const client = await connect(
      new ApiClient({ baseUrl: "http://api", fetchImpl: fakeFetch(200, { status: "ok" }) }),
    );
    const result = await client.callTool({ name: "get_system_status", arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.content)).toContain("ok");
  });

  it("reports an error when the API is unreachable", async () => {
    const failing = (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;
    const client = await connect(new ApiClient({ baseUrl: "http://api", fetchImpl: failing }));
    const result = await client.callTool({ name: "get_system_status", arguments: {} });
    expect(result.isError).toBe(true);
  });
});

describe("ApiClient", () => {
  it("sends the bearer token and only allows /api paths", async () => {
    let auth: string | null = null;
    const fetchImpl = (async (_url: URL, init: RequestInit) => {
      auth = new Headers(init.headers).get("authorization");
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const api = new ApiClient({ baseUrl: "http://api", apiKey: "k", fetchImpl });
    await api.request("/api/products");
    expect(auth).toBe("Bearer k");
    await expect(api.request("/etc/passwd")).rejects.toThrow();
  });

  it("throws on non-2xx responses", async () => {
    const api = new ApiClient({ baseUrl: "http://api", fetchImpl: fakeFetch(401, {}) });
    await expect(api.request("/api/products")).rejects.toThrow("401");
  });

  it("returns degraded health (503) instead of throwing", async () => {
    const api = new ApiClient({
      baseUrl: "http://api",
      fetchImpl: fakeFetch(503, { status: "degraded" }),
    });
    await expect(api.request("/api/health")).resolves.toEqual({ status: "degraded" });
  });
});
