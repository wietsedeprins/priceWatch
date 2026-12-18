import { z } from "zod";
import { parseProductFeed } from "../extract/feed-parser.js";
import type { ExtractedProduct } from "../extract/types.js";
import type { PoliteFetcher } from "../http/fetcher.js";
import { compareGtin } from "../matching/ean-matcher.js";
import { codeInTitle, nameSimilarity } from "../matching/model-matcher.js";
import type {
  DiscoveredOffer,
  DiscoveryProvider,
  ProviderContext,
  SearchQuery,
} from "../provider.interface.js";
import { resolveShipping } from "../pricing/shipping-calculator.js";
import { compactCode } from "../util/text.js";
import { toDiscoveredOffer } from "./jsonld.provider.js";

const moneyString = z.string().regex(/^\d{1,10}(\.\d{1,2})?$/);

/** Configuration of an official retailer product feed (stored in `search_sources.config`). */
export const feedConfigSchema = z.object({
  url: z.url().refine((u) => u.startsWith("https://"), "Feed URL must use HTTPS"),
  retailerName: z.string().min(1).max(200),
  country: z.enum(["BE", "NL", "DE", "FR"]),
  /** Optional shipping rule to Belgium, from the retailer's published conditions. */
  shippingToBelgium: z.object({ cost: moneyString, freeFrom: moneyString.optional() }).optional(),
});
export type FeedConfig = z.infer<typeof feedConfigSchema>;

/**
 * Official product feeds (Google Merchant format) that retailers publish for comparison
 * sites. Fetched through the polite fetcher (robots + rate limits) and cached per run.
 */
export class FeedProvider implements DiscoveryProvider {
  readonly name: string;
  readonly sourceType = "PRODUCT_FEED" as const;
  readonly priority = 20;
  readonly perLanguage = false;
  private cache: { at: number; items: ExtractedProduct[] } | null = null;

  constructor(
    readonly sourceName: string,
    private readonly config: FeedConfig,
    private readonly fetcher: PoliteFetcher,
    private readonly cacheTtlMs = 60 * 60 * 1000,
  ) {
    this.name = `feed:${sourceName}`;
  }

  supports(query: SearchQuery): boolean {
    return query.country === this.config.country;
  }

  private async items(signal: AbortSignal): Promise<ExtractedProduct[]> {
    if (this.cache && Date.now() - this.cache.at < this.cacheTtlMs) return this.cache.items;
    const page = await this.fetcher.fetchPage(this.config.url, {
      signal,
      maxBytes: 50 * 1024 * 1024,
      accept: "application/xml,text/xml,text/tab-separated-values,text/plain;q=0.9,*/*;q=0.5",
    });
    const items = parseProductFeed(page.body);
    this.cache = { at: Date.now(), items };
    return items;
  }

  async search(query: SearchQuery, ctx: ProviderContext): Promise<DiscoveredOffer[]> {
    const items = await this.items(ctx.signal);
    const codes = [query.model, query.mpn].filter((c): c is string => !!c).map(compactCode);
    const matches = items.filter((item) => {
      if (query.ean && compareGtin(query.ean, item.ean) === "MATCH") return true;
      if (
        codes.some((c) => (item.mpn && compactCode(item.mpn) === c) || codeInTitle(c, item.title))
      )
        return true;
      // Name-only candidates are passed on; the matcher decides (and rejects weak matches).
      return !query.ean && nameSimilarity(query.productName, item.title) >= 0.8;
    });
    const profile = this.config.shippingToBelgium;
    return matches.slice(0, 25).map((item) => {
      const withRetailer: ExtractedProduct = { ...item, retailerName: this.config.retailerName };
      // Configured shipping conditions apply only when the feed itself states none for BE.
      if (profile && withRetailer.shippingCost === undefined && withRetailer.productPrice) {
        const shipping = resolveShipping({ productPrice: withRetailer.productPrice, profile });
        if (shipping.status === "KNOWN") {
          withRetailer.shippingCost = shipping.cost;
          withRetailer.deliversToBelgium = true;
        }
      }
      return toDiscoveredOffer(withRetailer, {
        provider: this.name,
        sourceType: this.sourceType,
        sourceUrl: this.config.url,
        country: query.country,
      });
    });
  }
}
