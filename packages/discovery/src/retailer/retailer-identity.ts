import { COUNTRY_PROFILES } from "../query/country-profiles.js";
import type { SearchCountry } from "../provider.interface.js";
import { countryFromHost, registrableDomain } from "../util/url.js";

export interface RetailerIdentity {
  /** Registrable domain: the stable identity of a retailer ("coolblue.be"). */
  domain: string;
  name: string;
  /** Country implied by the domain, else the country that was searched. */
  country: SearchCountry;
  baseUrl: string;
}

const KNOWN_NAMES: Record<string, string> = Object.assign(
  {},
  ...Object.values(COUNTRY_PROFILES).map((p) => p.knownRetailers),
);

/**
 * Who sells the offer. Retailers are identified by their registrable domain, so
 * "www.shop.be" and "m.shop.be" are one retailer while "shop.be" and "shop.nl" are two.
 * A marketplace seller name is not used as the retailer name for known marketplaces.
 */
export function identifyRetailer(
  url: string,
  searchedCountry: SearchCountry,
  statedName?: string,
): RetailerIdentity {
  const parsed = new URL(url);
  const domain = registrableDomain(parsed.hostname);
  const name = KNOWN_NAMES[domain] ?? cleanName(statedName) ?? domain;
  return {
    domain,
    name,
    country: countryFromHost(parsed.hostname) ?? searchedCountry,
    baseUrl: `${parsed.protocol}//${parsed.hostname}`,
  };
}

function cleanName(name: string | undefined): string | undefined {
  const n = name?.replace(/\s+/g, " ").trim();
  return n && n.length <= 120 ? n : undefined;
}
