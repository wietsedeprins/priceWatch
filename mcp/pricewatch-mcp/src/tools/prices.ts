import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  country,
  money,
  mutate,
  ok,
  productId,
  read,
  toMoney,
  type ToolContext,
} from "./context.js";

interface ProductDetail {
  id: string;
  name: string;
  bestOffer: { id: string } | null;
  bestVerifiedOffer: { id: string } | null;
  priceStats: unknown;
}

interface OfferRow {
  id: string;
  verified: boolean;
  shippingKnown: boolean;
  inStock: boolean | null;
}

/** Trusted offers only: verified match, known shipping, not sold out (same basis as alerts). */
const trusted = (o: OfferRow) => o.verified && o.shippingKnown && o.inStock !== false;

export function registerPriceTools(server: McpServer, ctx: ToolContext): void {
  const { api } = ctx;

  server.registerTool(
    "run_price_check",
    {
      title: "Prijscontrole starten",
      description:
        "Start a price check now for one product, or for all active products when productId is omitted.",
      inputSchema: { productId: productId.optional() },
      annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ productId: id }) =>
      mutate(ctx, "run_price_check", id ?? "all", async () => {
        const result = id
          ? await api.request(`/api/products/${id}/check`, { method: "POST" })
          : await api.request("/api/checks", { method: "POST" });
        return ok(result, "Prijscontrole ingepland");
      }),
  );

  server.registerTool(
    "get_product_prices",
    {
      title: "Actuele prijzen",
      description:
        "Current offers of a product, cheapest total price first (price + shipping). " +
        "shippingKnown=false means shipping is UNKNOWN: such offers cannot trigger alerts.",
      inputSchema: {
        productId,
        country: country.optional(),
        inStockOnly: z.boolean().default(false),
        pageSize: z.number().int().min(1).max(100).default(20),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ productId: id, country: c, inStockOnly, pageSize }) =>
      read(async () =>
        ok(
          await api.request(`/api/products/${id}/offers`, {
            query: { country: c, ...(inStockOnly ? { inStock: true } : {}), pageSize },
          }),
        ),
      ),
  );

  server.registerTool(
    "get_price_history",
    {
      title: "Prijshistoriek",
      description:
        "Price history of a product. mode 'daily' (default) gives the lowest verified total price per day " +
        "and country; mode 'observations' gives the raw price observations.",
      inputSchema: {
        productId,
        days: z.number().int().min(1).max(365).default(90),
        country: country.optional(),
        mode: z.enum(["daily", "observations"]).default("daily"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ productId: id, days, country: c, mode }) =>
      read(async () => {
        if (mode === "daily") {
          return ok(
            await api.request(`/api/products/${id}/price-series`, { query: { days, country: c } }),
          );
        }
        const from = new Date(Date.now() - days * 86_400_000).toISOString();
        return ok(
          await api.request(`/api/products/${id}/history`, {
            query: { country: c, from, pageSize: 200 },
          }),
        );
      }),
  );

  server.registerTool(
    "set_price_threshold",
    {
      title: "Doelprijs instellen",
      description:
        "Set an alert rule. thresholdPrice alone = alert when the total price drops below it. " +
        "type EQUALS_THRESHOLD alerts at or below; PERCENTAGE_DROP needs percentage; " +
        "NEW_LOWEST_PRICE / NEW_OFFER need no value. enabled=false switches the rule off.",
      inputSchema: {
        productId,
        type: z
          .enum([
            "BELOW_THRESHOLD",
            "EQUALS_THRESHOLD",
            "PERCENTAGE_DROP",
            "NEW_LOWEST_PRICE",
            "NEW_OFFER",
          ])
          .default("BELOW_THRESHOLD"),
        thresholdPrice: money.optional(),
        percentage: z.number().positive().max(100).optional(),
        enabled: z.boolean().default(true),
      },
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    async ({ productId: id, type, thresholdPrice, percentage, enabled }) =>
      mutate(ctx, "set_price_threshold", id, async () => {
        let body: Record<string, unknown>;
        if (type === "BELOW_THRESHOLD" || type === "EQUALS_THRESHOLD") {
          if (thresholdPrice === undefined)
            throw new Error("thresholdPrice is verplicht voor dit regeltype");
          body = { type, thresholdPrice: toMoney(thresholdPrice), enabled };
        } else if (type === "PERCENTAGE_DROP") {
          if (percentage === undefined)
            throw new Error("percentage is verplicht voor PERCENTAGE_DROP");
          body = { type, percentage: toMoney(percentage), enabled };
        } else {
          body = { type, enabled };
        }
        return ok(
          await api.request(`/api/products/${id}/threshold`, { method: "POST", body }),
          "Prijsregel opgeslagen",
        );
      }),
  );

  server.registerTool(
    "get_best_offer",
    {
      title: "Goedkoopste aanbieding",
      description:
        "Cheapest trusted offer of a product (verified, known shipping, lowest total price) with price " +
        "statistics. cheapestUnverified is cheaper but uncertain (unknown shipping or unverified match). " +
        "With country, the cheapest trusted offer in that country.",
      inputSchema: { productId, country: country.optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ productId: id, country: c }) =>
      read(async () => {
        if (c) {
          const offers = await api.request<{ data: OfferRow[] }>(`/api/products/${id}/offers`, {
            query: { country: c, pageSize: 100 },
          });
          const best = offers.data.find(trusted) ?? null;
          const first = offers.data[0] ?? null;
          return ok({
            productId: id,
            country: c,
            bestOffer: best,
            ...(first && first.id !== best?.id ? { cheapestUnverified: first } : {}),
          });
        }
        const p = await api.request<ProductDetail>(`/api/products/${id}`);
        return ok({
          productId: p.id,
          name: p.name,
          bestOffer: p.bestVerifiedOffer,
          ...(p.bestOffer && p.bestOffer.id !== p.bestVerifiedOffer?.id
            ? { cheapestUnverified: p.bestOffer }
            : {}),
          priceStats: p.priceStats,
        });
      }),
  );
}
