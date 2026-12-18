/**
 * Thin client for the PriceWatch backend API. The MCP server never talks to
 * the database directly - every operation goes through this client, with the
 * caller's own API key, so the API enforces scopes, user isolation and audit logs.
 */
export class PriceWatchApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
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

type Query = Record<string, string | number | boolean | undefined>;

export class ApiClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: ApiClientOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  /** Same API, other credentials (HTTP transport: one client per caller key). */
  withApiKey(apiKey: string): ApiClient {
    return new ApiClient({ ...this.opts, apiKey });
  }

  async request<T = unknown>(
    path: string,
    init: { method?: string; body?: unknown; query?: Query } = {},
  ): Promise<T> {
    if (!path.startsWith("/api/") || path.includes("..")) {
      throw new Error("Only /api/* paths are allowed");
    }
    const url = new URL(path, this.opts.baseUrl);
    for (const [key, value] of Object.entries(init.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = {
      accept: "application/json",
      "x-pricewatch-client": "pricewatch-mcp",
    };
    if (this.opts.apiKey) headers.authorization = `Bearer ${this.opts.apiKey}`;
    if (init.body !== undefined) headers["content-type"] = "application/json";

    const response = await this.fetchImpl(url, {
      method: init.method ?? "GET",
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15_000),
      redirect: "error",
    });

    const text = await response.text();
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      data = undefined;
    }
    // Health endpoint returns 503 with a useful body when degraded.
    if (!response.ok && !(response.status === 503 && path === "/api/health")) {
      const error = (data as { error?: { code?: string; message?: string } } | undefined)?.error;
      const message = error?.message
        ? `PriceWatch API error ${response.status}: ${error.message}`
        : `PriceWatch API error: ${response.status}`;
      throw new PriceWatchApiError(response.status, message, error?.code);
    }
    return data as T;
  }
}
