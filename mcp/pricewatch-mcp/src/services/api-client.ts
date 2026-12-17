/**
 * Thin client for the PriceWatch backend API. The MCP server never talks to
 * the database directly - every operation goes through this client.
 */
export class PriceWatchApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "PriceWatchApiError";
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  apiKey?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class ApiClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: ApiClientOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async request<T = unknown>(
    path: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<T> {
    if (!path.startsWith("/api/")) throw new Error("Only /api/* paths are allowed");
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.opts.apiKey) headers.authorization = `Bearer ${this.opts.apiKey}`;
    if (init.body !== undefined) headers["content-type"] = "application/json";

    const response = await this.fetchImpl(new URL(path, this.opts.baseUrl), {
      method: init.method ?? "GET",
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15_000),
    });

    const text = await response.text();
    const data: unknown = text ? JSON.parse(text) : undefined;
    // Health endpoint returns 503 with a useful body when degraded.
    if (!response.ok && !(response.status === 503 && path === "/api/health")) {
      throw new PriceWatchApiError(response.status, `PriceWatch API error: ${response.status}`);
    }
    return data as T;
  }
}
