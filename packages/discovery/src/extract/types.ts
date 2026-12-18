import type { DiscoveredOffer } from "../provider.interface.js";

/** Product data read from a page or feed, before provenance is attached. */
export type ExtractedProduct = Omit<
  DiscoveredOffer,
  "provider" | "sourceType" | "sourceUrl" | "extractedAt" | "country" | "currency" | "url"
> & {
  currency?: string;
  url?: string;
};
