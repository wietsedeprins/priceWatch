import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ApiClient } from "./services/api-client.js";
import { registerSystemTools } from "./tools/system.js";

export function createMcpServer(api: ApiClient): McpServer {
  const server = new McpServer({ name: "pricewatch-mcp", version: "0.1.0" });
  registerSystemTools(server, api);
  return server;
}
