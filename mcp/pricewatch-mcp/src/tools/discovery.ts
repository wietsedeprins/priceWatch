import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { mutate, ok, productId, read, type ToolContext } from "./context.js";

export function registerDiscoveryTools(server: McpServer, ctx: ToolContext): void {
  const { api } = ctx;

  server.registerTool(
    "search_product",
    {
      title: "Nieuwe aanbiedingen zoeken",
      description:
        "Search all configured sources (BE, NL, DE, FR) for new offers of a product now. " +
        "Runs asynchronously in the worker; follow up with get_search_status.",
      inputSchema: { productId },
      annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ productId: id }) =>
      mutate(ctx, "search_product", id, async () => {
        const result = await api.request<{ queued: boolean }>(`/api/products/${id}/check`, {
          method: "POST",
        });
        return ok(
          result,
          result.queued
            ? "Zoekopdracht ingepland. Controleer de voortgang met get_search_status."
            : "Er loopt al een zoekopdracht voor dit product (zelfde minuut).",
        );
      }),
  );

  server.registerTool(
    "get_search_status",
    {
      title: "Zoekstatus",
      description: "Status of running checks and the most recent searches per source and country.",
      inputSchema: {
        productId: productId.optional(),
        limit: z.number().int().min(1).max(100).default(20),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ productId: id, limit }) =>
      read(async () =>
        ok(await api.request("/api/search-status", { query: { productId: id, limit } })),
      ),
  );
}
