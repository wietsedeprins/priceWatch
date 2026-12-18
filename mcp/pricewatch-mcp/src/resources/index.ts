import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ApiClient } from "../services/api-client.js";

interface ResourceDef {
  name: string;
  uri: string;
  title: string;
  description: string;
  load: (api: ApiClient) => Promise<unknown>;
}

/** Read-only resources; every read goes through the authenticated API. */
export const RESOURCES: ResourceDef[] = [
  {
    name: "products",
    uri: "pricewatch://products",
    title: "Gevolgde producten",
    description: "Active monitored products with price rules.",
    load: (api) => api.request("/api/products", { query: { active: true, pageSize: 100 } }),
  },
  {
    name: "alerts",
    uri: "pricewatch://alerts",
    title: "Actieve alerts",
    description: "Unresolved price alerts, newest first.",
    load: (api) => api.request("/api/alerts", { query: { active: true, pageSize: 50 } }),
  },
  {
    name: "settings",
    uri: "pricewatch://settings",
    title: "Instellingen",
    description:
      "User settings (daily check time, timezone, product limit) and notification channels.",
    load: async (api) => {
      const [settings, channels] = await Promise.all([
        api.request("/api/settings"),
        api.request("/api/notifications/channels"),
      ]);
      return { settings, channels };
    },
  },
  {
    name: "system",
    uri: "pricewatch://system",
    title: "Systeemstatus",
    description: "Health of API, database, Redis and the price-check queue.",
    load: (api) => api.request("/api/system/status"),
  },
];

export function registerResources(server: McpServer, api: ApiClient): void {
  for (const r of RESOURCES) {
    server.registerResource(
      r.name,
      r.uri,
      { title: r.title, description: r.description, mimeType: "application/json" },
      async (uri) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(await r.load(api), null, 2),
          },
        ],
      }),
    );
  }
}
