import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ok, read, type ToolContext } from "./context.js";

export function registerReportTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    "get_savings_report",
    {
      title: "Besparingsrapport",
      description:
        "Savings per active product over a period: highest vs current best total price, " +
        "distance to the threshold and the total savings.",
      inputSchema: { days: z.number().int().min(1).max(365).default(30) },
      annotations: { readOnlyHint: true },
    },
    async ({ days }) =>
      read(async () => ok(await ctx.api.request("/api/reports/savings", { query: { days } }))),
  );
}
