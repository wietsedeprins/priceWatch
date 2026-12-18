import { isValidGtin, normalizeGtin } from "@pricewatch/shared";
import type { ProductTarget, SearchCountry, SearchQuery } from "../provider.interface.js";
import { getCountryProfile } from "./country-profiles.js";
import { VOCABULARY } from "./translations.js";

/**
 * Build the search queries for one product in one country: one per search language
 * (BE: nl + fr). Identifier-first: an EAN query is the most precise and language-neutral,
 * so it is the main query text; brand + model or name follow as fallbacks.
 */
export function buildQueries(
  target: ProductTarget,
  country: SearchCountry,
  knownUrls: string[] = [],
): SearchQuery[] {
  const profile = getCountryProfile(country);
  const ean = target.ean ? normalizeGtin(target.ean) : undefined;
  const validEan = ean && isValidGtin(ean) ? ean : undefined;

  return profile.languages.map((language) => {
    const vocab = VOCABULARY[language];
    const conditionWord =
      target.condition !== "NEW" ? vocab.condition[target.condition] : vocab.buy;
    const descriptive: string[] = [];
    if (target.brand && target.model) {
      descriptive.push(target.brand, target.model);
    } else {
      descriptive.push(target.name);
      if (target.model && !includesWord(target.name, target.model)) descriptive.push(target.model);
    }
    descriptive.push(conditionWord);
    const descriptiveText = dedupeWords(descriptive.join(" "));

    const query: SearchQuery = {
      productName: target.name,
      country,
      language,
      condition: target.condition,
      text: validEan ?? descriptiveText,
      knownUrls,
    };
    if (validEan) query.fallbackText = descriptiveText;
    if (target.brand) query.brand = target.brand;
    if (target.model) query.model = target.model;
    if (validEan) query.ean = validEan;
    if (target.mpn) query.mpn = target.mpn;
    return query;
  });
}

function includesWord(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

function dedupeWords(text: string): string {
  const seen = new Set<string>();
  return text
    .split(/\s+/)
    .filter((w) => {
      const k = w.toLowerCase();
      if (!w || seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .join(" ");
}
