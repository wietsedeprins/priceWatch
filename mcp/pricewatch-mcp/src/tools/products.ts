import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  countries,
  money,
  mutate,
  ok,
  productId,
  read,
  toMoney,
  type ToolContext,
} from "./context.js";

const condition = z.enum(["NEW", "REFURBISHED", "USED"]);
const frequency = z.enum(["DAILY", "MANUAL"]);
const text = (max: number) => z.string().trim().max(max);

export function registerProductTools(server: McpServer, ctx: ToolContext): void {
  const { api } = ctx;

  server.registerTool(
    "add_product",
    {
      title: "Product toevoegen",
      description:
        "Add a product to monitor (max 25 active products). Prefer an EAN for reliable matching. " +
        "Optional thresholdPrice creates a 'below threshold' alert rule (total price incl. shipping).",
      inputSchema: {
        name: text(255).min(2),
        brand: text(120).optional(),
        model: text(120).optional(),
        ean: z
          .string()
          .regex(/^\d{8,14}$/)
          .optional()
          .describe("EAN/GTIN, 8-14 cijfers"),
        mpn: text(64).min(2).optional(),
        condition: condition.optional(),
        countries: countries.optional().describe("Standaard BE, NL, DE en FR"),
        frequency: frequency.optional(),
        thresholdPrice: money.optional(),
      },
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    async (input) =>
      mutate(ctx, "add_product", undefined, async () => {
        const body = {
          ...input,
          ...(input.thresholdPrice !== undefined
            ? { thresholdPrice: toMoney(input.thresholdPrice) }
            : {}),
        };
        const product = await api.request<{ id: string; name: string }>("/api/products", {
          method: "POST",
          body,
        });
        return ok(product, `Product toegevoegd: ${product.name} (${product.id})`);
      }),
  );

  server.registerTool(
    "update_product",
    {
      title: "Product wijzigen",
      description:
        "Update a monitored product (name, brand, model, condition, countries, frequency, active).",
      inputSchema: {
        productId,
        name: text(255).min(2).optional(),
        brand: text(120).optional(),
        model: text(120).optional(),
        condition: condition.optional(),
        countries: countries.optional(),
        frequency: frequency.optional(),
        active: z
          .boolean()
          .optional()
          .describe("true = opnieuw activeren (telt mee voor de limiet van 25)"),
      },
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    async ({ productId: id, ...changes }) =>
      mutate(ctx, "update_product", id, async () => {
        if (Object.keys(changes).length === 0) throw new Error("Geen wijzigingen opgegeven");
        const product = await api.request(`/api/products/${id}`, {
          method: "PATCH",
          body: changes,
        });
        return ok(product, "Product bijgewerkt");
      }),
  );

  server.registerTool(
    "remove_product",
    {
      title: "Product deactiveren",
      description:
        "Stop monitoring a product (soft delete: price history is kept, can be re-activated).",
      inputSchema: { productId },
      annotations: { destructiveHint: true, idempotentHint: true },
    },
    async ({ productId: id }) =>
      mutate(ctx, "remove_product", id, async () => {
        await api.request(`/api/products/${id}`, { method: "DELETE" });
        return ok({ productId: id, active: false }, "Product gedeactiveerd");
      }),
  );

  server.registerTool(
    "list_products",
    {
      title: "Gevolgde producten",
      description: "List monitored products, optionally filtered by text or country.",
      inputSchema: {
        activeOnly: z.boolean().default(true),
        query: text(100).min(1).optional(),
        country: countries.element.optional(),
        page: z.number().int().min(1).max(1000).default(1),
        pageSize: z.number().int().min(1).max(100).default(25),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ activeOnly, query, country, page, pageSize }) =>
      read(async () =>
        ok(
          await api.request("/api/products", {
            query: { ...(activeOnly ? { active: true } : {}), q: query, country, page, pageSize },
          }),
        ),
      ),
  );

  server.registerTool(
    "get_product",
    {
      title: "Productdetails",
      description:
        "Get product details: identifiers, price rules, best offer and price statistics.",
      inputSchema: { productId },
      annotations: { readOnlyHint: true },
    },
    async ({ productId: id }) => read(async () => ok(await api.request(`/api/products/${id}`))),
  );
}
