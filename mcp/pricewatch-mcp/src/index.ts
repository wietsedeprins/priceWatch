#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createLogger, onShutdown, startHealthServer } from "@pricewatch/shared";
import { loadMcpEnv } from "./env.js";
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
const api = new ApiClient({ baseUrl: env.PRICEWATCH_API_URL, apiKey: env.PRICEWATCH_API_KEY });

if (env.MCP_TRANSPORT === "stdio") {
  const server = createMcpServer(api);
  await server.connect(new StdioServerTransport());
  logger.info("PriceWatch MCP server running on STDIO");
  onShutdown(logger, () => server.close());
} else {
  // Placeholder: the authenticated Streamable HTTP transport is built in Sprint 5.
  // Until then the container only exposes an internal health endpoint.
  const health = startHealthServer({
    service: "mcp",
    port: env.MCP_PORT,
    host: env.MCP_HOST,
    checks: {},
  });
  logger.warn(
    { port: env.MCP_PORT },
    "HTTP transport not implemented yet (Sprint 5); serving /health only",
  );
  onShutdown(logger, () => new Promise<void>((r) => health.close(() => r())));
}
