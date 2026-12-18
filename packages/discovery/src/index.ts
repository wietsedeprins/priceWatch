/**
 * @pricewatch/discovery - automated offer discovery for BE, NL, DE and FR.
 * Providers (Search API, product feeds, JSON-LD, Playwright, mock) behind one interface,
 * matching and variant detection, price/shipping extraction and access safety.
 * Database-free; the worker persists the results.
 */
export * from "./provider.interface.js";
export * from "./discovery.service.js";
export * from "./query/country-profiles.js";
export * from "./query/query-builder.js";
export * from "./query/translations.js";
export * from "./matching/confidence.js";
export * from "./matching/ean-matcher.js";
export * from "./matching/model-matcher.js";
export * from "./matching/variant-detector.js";
export * from "./pricing/price-extractor.js";
export * from "./pricing/shipping-calculator.js";
export * from "./pricing/total-price.js";
export * from "./safety/domain-policy.js";
export * from "./safety/rate-limiter.js";
export * from "./safety/robots-policy.js";
export * from "./http/fetcher.js";
export * from "./extract/jsonld.js";
export * from "./extract/feed-parser.js";
export * from "./extract/page-extractor.js";
export type * from "./extract/types.js";
export * from "./providers/mock.provider.js";
export * from "./providers/search-api.provider.js";
export * from "./providers/feed.provider.js";
export * from "./providers/jsonld.provider.js";
export * from "./providers/playwright.provider.js";
export * from "./retailer/retailer-identity.js";
export * from "./util/url.js";
export * from "./util/errors.js";
export * from "./factory.js";
