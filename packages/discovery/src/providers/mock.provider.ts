import { addMoney, centsToMoney, moneyToCents } from "@pricewatch/shared";
import type {
  DiscoveredOffer,
  DiscoveryProvider,
  ProviderContext,
  SearchCountry,
  SearchQuery,
} from "../provider.interface.js";
import { abortableSleep } from "../safety/rate-limiter.js";

export interface MockProviderOptions {
  /** Base product price for the generated offers (default "199.99"). */
  basePrice?: string;
  /** Countries for which the provider throws (simulated outage). */
  failCountries?: SearchCountry[];
  /** Artificial latency per search (to test timeouts). */
  delayMs?: number;
  /** Fixed timestamp for deterministic output. */
  now?: () => Date;
}

/**
 * Deterministic provider for tests and local development without paid APIs. It generates,
 * per country, a realistic mix: matching offers (known and UNKNOWN shipping) and offers
 * that must be rejected (wrong variant, accessory, other condition, excl. VAT, no delivery
 * to Belgium). Never used in production unless SEARCH_PROVIDER=mock.
 */
export class MockDiscoveryProvider implements DiscoveryProvider {
  readonly name = "mock";
  readonly sourceType = "SEARCH_API" as const;
  readonly priority = 10;
  calls: SearchQuery[] = [];

  constructor(private readonly options: MockProviderOptions = {}) {}

  async search(query: SearchQuery, ctx: ProviderContext): Promise<DiscoveredOffer[]> {
    this.calls.push(query);
    if (this.options.delayMs) await abortableSleep(this.options.delayMs, ctx.signal);
    if (this.options.failCountries?.includes(query.country)) {
      throw new Error(`Mock provider outage for ${query.country}`);
    }
    // BE has two search languages; the French query returns the same shops (deduplicated later).
    const base = this.options.basePrice ?? "199.99";
    const now = (this.options.now?.() ?? new Date()).toISOString();
    const tld = query.country.toLowerCase();
    const name = [query.brand, query.model].filter(Boolean).join(" ") || query.productName;
    const slug = encodeURIComponent(name.toLowerCase().replace(/\s+/g, "-"));
    const make = (shop: string, path: string, o: Partial<DiscoveredOffer>): DiscoveredOffer => {
      // Reserved-looking hosts: the mock never fetches anything.
      const url = `https://www.pricewatch-mock-${shop}.${tld}/${path}/${slug}`;
      const offer: DiscoveredOffer = {
        title: name,
        url,
        retailerName: `${shop[0]!.toUpperCase()}${shop.slice(1)} ${query.country}`,
        currency: "EUR",
        country: query.country,
        condition: "NEW",
        inStock: true,
        priceIncludesVat: true,
        provider: this.name,
        sourceType: "JSON_LD",
        sourceUrl: url,
        extractedAt: now,
        ...o,
      };
      if (query.brand) offer.brand ??= query.brand;
      return offer;
    };
    const identity: Partial<DiscoveredOffer> = {};
    if (query.ean) identity.ean = query.ean;
    if (query.model) identity.model = query.model;

    const offers: DiscoveredOffer[] = [];
    // 1. Exact match, shipping to Belgium stated.
    offers.push(
      make("bestshop", "p", {
        ...identity,
        productPrice: base,
        shippingCost: "4.99",
        deliversToBelgium: true,
      }),
    );
    // 2. Exact match, shipping to Belgium UNKNOWN (never assumed 0).
    offers.push(
      make("megastore", "product", {
        ...identity,
        productPrice: cheaper(base),
        inStock: query.country !== "FR",
      }),
    );
    // 3. Wrong variant: different pack size (2-pack).
    offers.push(
      make("bulkdeals", "p", {
        title: `${name} 2-pack`,
        productPrice: addMoney(base, base),
        shippingCost: "0.00",
        deliversToBelgium: true,
      }),
    );
    // 4. Accessory for the product.
    offers.push(
      make("gadgets", "p", {
        title: `Beschermhoes geschikt voor ${name}`,
        productPrice: "14.99",
        shippingCost: "2.99",
      }),
    );
    if (query.country === "DE") {
      // 5. Refurbished listing, and a price excluding VAT.
      offers.push(
        make("refurbworld", "p", {
          ...identity,
          title: `${name} (generalüberholt)`,
          condition: "REFURBISHED",
          productPrice: "149.00",
        }),
      );
      offers.push(
        make("b2bshop", "p", { ...identity, productPrice: "165.00", priceIncludesVat: false }),
      );
    }
    if (query.country === "FR") {
      // 6. Retailer that explicitly does not deliver to Belgium.
      offers.push(
        make("francedirect", "p", {
          ...identity,
          productPrice: "175.00",
          deliversToBelgium: false,
        }),
      );
    }
    return offers;
  }
}

/** base - 10.00 (at least 1.00), exact. */
function cheaper(base: string): string {
  const cents = moneyToCents(base) - 1000n;
  return centsToMoney(cents < 100n ? 100n : cents);
}
