import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { runHealthChecks, type HealthCheck, type Logger } from "@pricewatch/shared";
import { AuthError, Authenticator, RateLimiter } from "./auth/authenticate.js";
import { createMcpServer } from "./server.js";
import type { ApiClient } from "./services/api-client.js";

export interface McpHttpOptions {
  /** API client without credentials: each request uses the caller's own key. */
  api: ApiClient;
  logger: Logger;
  /** Accepted Host headers (host or host:port, lower case). Empty = any (development only). */
  allowedHosts: string[];
  /** Accepted Origin headers for browser-based clients; requests without Origin are allowed. */
  allowedOrigins: string[];
  /** Require HTTPS as seen by the reverse proxy (X-Forwarded-Proto: https). */
  requireHttps: boolean;
  rateLimitMax: number;
  authCacheMs?: number;
  maxBodyBytes?: number;
  checks?: Record<string, HealthCheck>;
  now?: () => number;
}

const MCP_PATH = "/mcp";

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  if (res.headersSent) return;
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

/** JSON-RPC error envelope (what MCP clients expect from the transport). */
function rpcError(
  res: ServerResponse,
  status: number,
  message: string,
  headers: Record<string, string> = {},
) {
  sendJson(res, status, { jsonrpc: "2.0", error: { code: -32000, message }, id: null }, headers);
}

async function readBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new RangeError("Request body too large");
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? (JSON.parse(text) as unknown) : undefined;
}

/**
 * Streamable HTTP transport (stateless: one MCP server per request). Order of checks:
 * HTTPS -> Host -> Origin -> API key (verified by the backend) -> rate limit -> MCP.
 */
export function createMcpHttpServer(opts: McpHttpOptions): Server {
  const authenticator = new Authenticator(opts.api, opts.authCacheMs, opts.now);
  const limiter = new RateLimiter(opts.rateLimitMax, 60_000, opts.now);
  const allowedHosts = new Set(opts.allowedHosts.map((h) => h.toLowerCase()));
  const allowedOrigins = new Set(opts.allowedOrigins);
  const maxBody = opts.maxBodyBytes ?? 1024 * 1024;

  async function handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (opts.requireHttps && req.headers["x-forwarded-proto"] !== "https") {
      return rpcError(res, 403, "HTTPS vereist");
    }
    const host = (req.headers.host ?? "").toLowerCase();
    if (allowedHosts.size > 0 && !allowedHosts.has(host)) {
      opts.logger.warn({ host }, "MCP request with unexpected Host refused");
      return rpcError(res, 403, "Ongeldige Host");
    }
    const origin = req.headers.origin;
    if (origin !== undefined && !allowedOrigins.has(origin)) {
      opts.logger.warn({ origin }, "MCP request with unexpected Origin refused");
      return rpcError(res, 403, "Ongeldige Origin");
    }
    if (req.method !== "POST") {
      // Stateless server: no standalone SSE stream (GET) and no sessions to delete.
      return rpcError(res, 405, "Methode niet toegestaan", { allow: "POST" });
    }

    let caller;
    try {
      caller = await authenticator.authenticate(req);
    } catch (err) {
      const status = err instanceof AuthError ? err.status : 401;
      const message = err instanceof Error ? err.message : "Niet geautoriseerd";
      return rpcError(
        res,
        status,
        message,
        status === 401 ? { "www-authenticate": 'Bearer realm="pricewatch-mcp"' } : {},
      );
    }

    const retryAfter = limiter.hit(caller.keyHash);
    if (retryAfter !== null) {
      opts.logger.warn({ key: caller.keyHash.slice(0, 12) }, "MCP rate limit exceeded");
      return rpcError(res, 429, "Te veel verzoeken", { "retry-after": String(retryAfter) });
    }

    let body: unknown;
    try {
      body = await readBody(req, maxBody);
    } catch (err) {
      return rpcError(
        res,
        err instanceof RangeError ? 413 : 400,
        err instanceof RangeError ? "Verzoek te groot" : "Ongeldige JSON",
      );
    }

    const log = opts.logger.child({ user: caller.userId, key: caller.keyHash.slice(0, 12) });
    const server = createMcpServer(caller.api, {
      logMutation: (entry) => log.info({ ...entry, transport: "http" }, "MCP mutation"),
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  return createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/health/live" && req.method === "GET") {
      return sendJson(res, 200, { status: "ok", service: "mcp" });
    }
    if (path === "/health" && req.method === "GET") {
      void runHealthChecks("mcp", opts.checks ?? {}).then((report) =>
        sendJson(res, report.status === "ok" ? 200 : 503, report),
      );
      return;
    }
    if (path === MCP_PATH) {
      handleMcp(req, res).catch((err: unknown) => {
        opts.logger.error({ err }, "MCP request failed");
        rpcError(res, 500, "Interne fout");
      });
      return;
    }
    sendJson(res, 404, { error: "Not found" });
  });
}
