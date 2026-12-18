#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createLogger, onShutdown } from "@pricewatch/shared";
import { loadMcpEnv } from "./env.js";
import { createMcpHttpServer } from "./http.js";
import { createMcpServer } from "./server.js";
import { ApiClient } from "./services/api-client.js";

const env = loadMcpEnv();
// stdout carries the MCP protocol in STDIO mode: always log to stderr.
const logger = createLogger({
  service: "mcp",
  level: env.LOG_LEVEL,
  pretty: env.LOG_PRETTY,
  stderr: true,
});

if (env.MCP_TRANSPORT === "stdio") {
  const api = new ApiClient({
    baseUrl: env.PRICEWATCH_API_URL,
    ...(env.PRICEWATCH_API_KEY ? { apiKey: env.PRICEWATCH_API_KEY } : {}),
  });
  if (!env.PRICEWATCH_API_KEY)
    logger.warn("PRICEWATCH_API_KEY is not set: API calls will be refused");
  const server = createMcpServer(api, {
    logMutation: (entry) => logger.info({ ...entry, transport: "stdio" }, "MCP mutation"),
  });
  await server.connect(new StdioServerTransport());
  logger.info("PriceWatch MCP server running on STDIO");
  onShutdown(logger, () => server.close());
} else {
  // Never use a server-wide key over HTTP: every caller brings its own scoped API key.
  const api = new ApiClient({ baseUrl: env.PRICEWATCH_API_URL });
  const server = createMcpHttpServer({
    api,
    logger,
    allowedHosts: env.MCP_ALLOWED_HOSTS,
    allowedOrigins: env.MCP_ALLOWED_ORIGINS,
    requireHttps: env.MCP_REQUIRE_HTTPS,
    rateLimitMax: env.MCP_RATE_LIMIT_MAX,
    checks: {
      api: async () => {
        await api.request("/api/health/live");
        return true;
      },
    },
  });
  server.listen(env.MCP_PORT, env.MCP_HOST);
  if (env.MCP_ALLOWED_HOSTS.length === 0) {
    logger.warn("MCP_ALLOWED_HOSTS/APP_URL not set: Host header is not validated");
  }
  logger.info(
    { port: env.MCP_PORT, hosts: env.MCP_ALLOWED_HOSTS, requireHttps: env.MCP_REQUIRE_HTTPS },
    "PriceWatch MCP server running on Streamable HTTP (/mcp)",
  );
  onShutdown(logger, () => new Promise<void>((r) => server.close(() => r())));
}
