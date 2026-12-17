export type SearchCountry = "BE" | "NL" | "DE" | "FR";
export type SearchLanguage = "nl" | "fr" | "de";
export type OfferCondition = "NEW" | "USED" | "REFURBISHED";

export interface SearchQuery {
  productName: string;
  brand?: string;
  model?: string;
  ean?: string;
  country: SearchCountry;
  language: SearchLanguage;
}

/**
 * An offer as returned by a provider. Prices are decimal strings (e.g. "199.99")
 * so no floating point is involved; `shippingCost` undefined means UNKNOWN, never 0.
 */
export interface DiscoveredOffer {
  title: string;
  url: string;
  retailerName?: string;
  productPrice?: string;
  shippingCost?: string;
  currency: string;
  country: SearchCountry;
  ean?: string;
  model?: string;
  inStock?: boolean;
  condition?: OfferCondition;
}

export interface DiscoveryProvider {
  name: string;
  search(query: SearchQuery): Promise<DiscoveredOffer[]>;
}
