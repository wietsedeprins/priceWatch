import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ApiClient } from "../services/api-client.js";

/** get_system_status - the only tool in the Sprint 0 placeholder. The other 15 follow in Sprint 5. */
export function registerSystemTools(server: McpServer, api: ApiClient): void {
  server.registerTool(
    "get_system_status",
    {
      title: "Systeemstatus",
      description: "Get the PriceWatch system status (API, database and Redis health).",
      inputSchema: {},
    },
    async () => {
      try {
        const data = await api.request("/api/health");
        return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unknown error";
        return {
          isError: true,
          content: [{ type: "text", text: `PriceWatch API niet bereikbaar: ${message}` }],
        };
      }
    },
  );
}
