import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerPrompts } from "./prompts/index.js";
import { registerResources } from "./resources/index.js";
import type { ApiClient } from "./services/api-client.js";
import { registerAlertTools } from "./tools/alerts.js";
import type { MutationLogger } from "./tools/context.js";
import { registerDiscoveryTools } from "./tools/discovery.js";
import { registerPriceTools } from "./tools/prices.js";
import { registerProductTools } from "./tools/products.js";
import { registerReportTools } from "./tools/reports.js";
import { registerSettingsTools } from "./tools/settings.js";

export const SERVER_INFO = { name: "pricewatch-mcp", version: "1.0.0" } as const;

/** The 16 PriceWatch tools. No shell, file or database tools: everything goes through the API. */
export const TOOL_NAMES = [
  "add_product",
  "update_product",
  "remove_product",
  "list_products",
  "get_product",
  "search_product",
  "get_search_status",
  "run_price_check",
  "get_product_prices",
  "get_price_history",
  "set_price_threshold",
  "get_best_offer",
  "get_active_alerts",
  "get_savings_report",
  "get_system_status",
  "update_notification_settings",
] as const;

export interface McpServerOptions {
  logMutation?: MutationLogger;
}

export function createMcpServer(api: ApiClient, opts: McpServerOptions = {}): McpServer {
  const server = new McpServer(SERVER_INFO, {
    instructions:
      "PriceWatch bewaakt productprijzen in BE, NL, DE en FR. Prijzen zijn totaalprijzen in EUR " +
      "(prijs + verzending, levering in België). Onbekende verzending is nooit 0. Maximaal 25 actieve producten.",
  });
  const ctx = { api, logMutation: opts.logMutation ?? (() => undefined) };
  registerProductTools(server, ctx);
  registerDiscoveryTools(server, ctx);
  registerPriceTools(server, ctx);
  registerAlertTools(server, ctx);
  registerReportTools(server, ctx);
  registerSettingsTools(server, ctx);
  registerResources(server, api);
  registerPrompts(server);
  return server;
}
