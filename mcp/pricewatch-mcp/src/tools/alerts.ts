import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ok, productId, read, type ToolContext } from "./context.js";

export function registerAlertTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    "get_active_alerts",
    {
      title: "Actieve meldingen",
      description: "Price alerts that have not been resolved yet, newest first.",
      inputSchema: {
        productId: productId.optional(),
        pageSize: z.number().int().min(1).max(100).default(20),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ productId: id, pageSize }) =>
      read(async () =>
        ok(
          await ctx.api.request("/api/alerts", {
            query: { active: true, productId: id, pageSize },
          }),
        ),
      ),
  );
}
