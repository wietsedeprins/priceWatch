import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const user = (text: string) => ({
  messages: [{ role: "user" as const, content: { type: "text" as const, text } }],
});

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "daily_price_report",
    {
      title: "Dagelijks prijsrapport",
      description: "Summarise today's prices, alerts and savings in Dutch.",
      argsSchema: {
        days: z
          .string()
          .regex(/^\d{1,3}$/)
          .optional(),
      },
    },
    ({ days }) =>
      user(
        `Maak een kort Nederlandstalig dagrapport van PriceWatch. Gebruik get_savings_report ` +
          `(days=${days ?? "30"}), get_active_alerts en get_system_status. Toon per product de ` +
          `huidige laagste totaalprijs (incl. verzending), het verschil met de doelprijs en ` +
          `nieuwe alerts. Vermeld producten met onbekende verzendkosten apart en verzin nooit ` +
          `prijzen of verzendkosten die de tools niet teruggeven.`,
      ),
  );

  server.registerPrompt(
    "find_best_price",
    {
      title: "Beste prijs zoeken",
      description: "Find the cheapest verified offer for a product (delivery to Belgium).",
      argsSchema: { productId: z.string().describe("Id uit list_products") },
    },
    ({ productId }) =>
      user(
        `Zoek de beste prijs voor product ${productId}. Gebruik get_best_offer en ` +
          `get_product_prices (alle landen), en zo nodig search_product gevolgd door ` +
          `get_search_status. Vergelijk op totaalprijs (prijs + verzending + verplichte kosten, ` +
          `levering in België). Aanbiedingen met onbekende verzending (shippingKnown=false) of ` +
          `zonder verificatie zijn niet betrouwbaar; benoem dat expliciet.`,
      ),
  );

  server.registerPrompt(
    "analyze_price_history",
    {
      title: "Prijshistoriek analyseren",
      description: "Analyse the price trend of a product and advise whether to buy now.",
      argsSchema: {
        productId: z.string().describe("Id uit list_products"),
        days: z
          .string()
          .regex(/^\d{1,3}$/)
          .optional(),
      },
    },
    ({ productId, days }) =>
      user(
        `Analyseer de prijshistoriek van product ${productId} over ${days ?? "90"} dagen met ` +
          `get_price_history (mode daily) en get_product. Beschrijf trend, laagste en hoogste ` +
          `totaalprijs per land, en of de huidige prijs dicht bij het historische minimum ligt. ` +
          `Geef een voorzichtig koopadvies in het Nederlands.`,
      ),
  );
}
