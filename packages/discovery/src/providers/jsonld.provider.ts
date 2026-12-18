import type { PageExtractor } from "../extract/page-extractor.js";
import type { ExtractedProduct } from "../extract/types.js";
import type {
  DiscoveredOffer,
  DiscoveryProvider,
  ProviderContext,
  SearchCountry,
  SearchQuery,
} from "../provider.interface.js";
import { canonicalizeUrl } from "../util/url.js";
import { errorMessage } from "../util/errors.js";

/** Attach provenance to an extracted product. */
export function toDiscoveredOffer(
  p: ExtractedProduct,
  meta: {
    provider: string;
    sourceType: DiscoveredOffer["sourceType"];
    sourceUrl: string;
    country: SearchCountry;
    now?: Date;
  },
): DiscoveredOffer {
  const { url, currency, ...rest } = p;
  return {
    ...rest,
    url: canonicalizeUrl(url ?? meta.sourceUrl) ?? meta.sourceUrl,
    // A price without a stated currency is not assumed to be EUR.
    currency: currency ?? "UNKNOWN",
    country: meta.country,
    provider: meta.provider,
    sourceType: meta.sourceType,
    sourceUrl: meta.sourceUrl,
    extractedAt: (meta.now ?? new Date()).toISOString(),
  };
}

/**
 * Re-checks known product pages (offers found earlier) by reading their schema.org
 * JSON-LD. This is the daily price check for offers we already know.
 */
export class JsonLdProvider implements DiscoveryProvider {
  readonly name = "jsonld";
  readonly sourceType = "JSON_LD" as const;
  readonly priority = 30;
  readonly perLanguage = false;

  constructor(private readonly extractor: PageExtractor) {}

  supports(query: SearchQuery): boolean {
    return (query.knownUrls?.length ?? 0) > 0;
  }

  async search(query: SearchQuery, ctx: ProviderContext): Promise<DiscoveredOffer[]> {
    const offers: DiscoveredOffer[] = [];
    const errors: unknown[] = [];
    for (const url of query.knownUrls ?? []) {
      ctx.signal.throwIfAborted();
      try {
        const page = await this.extractor.extract(url, ctx.signal);
        for (const p of page.products) {
          offers.push(
            toDiscoveredOffer(
              { ...p, url: page.finalUrl },
              {
                provider: this.name,
                sourceType: page.method,
                sourceUrl: page.finalUrl,
                country: query.country,
              },
            ),
          );
        }
      } catch (err) {
        if (ctx.signal.aborted) throw err;
        errors.push(err);
        ctx.warn?.(`${url}: ${errorMessage(err)}`);
      }
    }
    if (offers.length === 0 && errors.length > 0)
      throw new AggregateError(errors, "All known pages failed");
    return offers;
  }
}
