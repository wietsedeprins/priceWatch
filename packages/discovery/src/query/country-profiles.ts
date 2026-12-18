import type { SearchCountry, SearchLanguage } from "../provider.interface.js";

export interface CountryProfile {
  code: SearchCountry;
  name: string;
  currency: "EUR";
  /** Search languages, in order of preference. */
  languages: SearchLanguage[];
  /** Country-code top-level domain. */
  tld: string;
  /** Standard VAT rate (percent), for information; consumer prices must include VAT. */
  standardVatRate: number;
  /**
   * Well-known retail domains in this country, used to name retailers and as hints.
   * Being listed grants nothing: robots policy, terms and rate limits still apply.
   */
  knownRetailers: Record<string, string>;
}

export const COUNTRY_PROFILES: Record<SearchCountry, CountryProfile> = {
  BE: {
    code: "BE",
    name: "België",
    currency: "EUR",
    languages: ["nl", "fr"],
    tld: "be",
    standardVatRate: 21,
    knownRetailers: {
      "coolblue.be": "Coolblue",
      "bol.com": "bol",
      "mediamarkt.be": "MediaMarkt",
      "krefel.be": "Krëfel",
      "vandenborre.be": "Vanden Borre",
      "fnac.be": "Fnac",
    },
  },
  NL: {
    code: "NL",
    name: "Nederland",
    currency: "EUR",
    languages: ["nl"],
    tld: "nl",
    standardVatRate: 21,
    knownRetailers: {
      "coolblue.nl": "Coolblue",
      "bol.com": "bol",
      "mediamarkt.nl": "MediaMarkt",
      "amazon.nl": "Amazon",
    },
  },
  DE: {
    code: "DE",
    name: "Duitsland",
    currency: "EUR",
    languages: ["de"],
    tld: "de",
    standardVatRate: 19,
    knownRetailers: {
      "mediamarkt.de": "MediaMarkt",
      "saturn.de": "Saturn",
      "otto.de": "OTTO",
      "amazon.de": "Amazon",
    },
  },
  FR: {
    code: "FR",
    name: "Frankrijk",
    currency: "EUR",
    languages: ["fr"],
    tld: "fr",
    standardVatRate: 20,
    knownRetailers: {
      "fnac.com": "Fnac",
      "darty.com": "Darty",
      "boulanger.com": "Boulanger",
      "cdiscount.com": "Cdiscount",
      "amazon.fr": "Amazon",
    },
  },
};

export function getCountryProfile(country: SearchCountry): CountryProfile {
  return COUNTRY_PROFILES[country];
}
