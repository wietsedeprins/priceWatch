import type { SearchCountry } from "../provider.interface.js";

const TRACKING_PARAMS = new Set([
  "gclid",
  "gclsrc",
  "dclid",
  "fbclid",
  "msclkid",
  "yclid",
  "mc_cid",
  "mc_eid",
  "_ga",
  "ref",
  "referrer",
  "affiliate",
  "aff_id",
  "srsltid",
]);

/** Parse an absolute http(s) URL; returns null for anything else. */
export function parseHttpUrl(input: string, base?: string): URL | null {
  try {
    const url = new URL(input, base);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/**
 * Canonical form used for deduplication and as the stored offer URL:
 * lowercase host, no fragment, no default port, tracking parameters removed,
 * remaining parameters sorted, no trailing slash (except the root).
 */
export function canonicalizeUrl(input: string): string | null {
  const url = parseHttpUrl(input);
  if (!url) return null;
  url.hash = "";
  url.hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  const params = [...url.searchParams.entries()]
    .filter(
      ([key]) => !key.toLowerCase().startsWith("utm_") && !TRACKING_PARAMS.has(key.toLowerCase()),
    )
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  url.search = "";
  for (const [k, v] of params) url.searchParams.append(k, v);
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
    url.pathname = url.pathname.replace(/\/+$/, "");
  }
  return url.toString();
}

/** Second-level suffixes that are commonly used as public suffixes. */
const MULTI_PART_SUFFIXES = new Set(["co.uk", "com.au", "co.nz", "com.br"]);

/**
 * The retailer's registrable domain ("www.shop.example.be" -> "example.be").
 * Retailer identity is keyed on this domain.
 */
export function registrableDomain(hostname: string): string {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  const labels = host.split(".");
  if (labels.length <= 2) return host;
  const lastTwo = labels.slice(-2).join(".");
  if (MULTI_PART_SUFFIXES.has(lastTwo)) return labels.slice(-3).join(".");
  return lastTwo;
}

const TLD_COUNTRY: Record<string, SearchCountry> = { be: "BE", nl: "NL", de: "DE", fr: "FR" };

/** Country implied by a country-code TLD, if it is one of ours. */
export function countryFromHost(hostname: string): SearchCountry | undefined {
  const tld = hostname.toLowerCase().split(".").pop() ?? "";
  return TLD_COUNTRY[tld];
}
