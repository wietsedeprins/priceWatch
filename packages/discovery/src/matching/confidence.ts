import type { DiscoveredOffer, ProductTarget } from "../provider.interface.js";
import { compareGtin, findGtinsInText } from "./ean-matcher.js";
import { brandInTitle, compareModel, nameSimilarity } from "./model-matcher.js";
import {
  detectConditionInText,
  detectVariantConflicts,
  extractVariantAttributes,
  looksLikeAccessory,
} from "./variant-detector.js";

/** Indicative scores from the specification (docs/ARCHITECTURE.md, "Matching en betrouwbaarheid"). */
export const MATCH_SCORES = {
  EXACT_GTIN: 100,
  EXACT_MODEL: 95,
  BRAND_MODEL_ATTRIBUTES: 85,
  NAME_ATTRIBUTES: 70,
  NAME_ONLY: 40,
} as const;

/** Minimum score to keep an offer at all (40 = name only: never used). */
export const MIN_ACCEPT_SCORE = 70;
/** Minimum score for an identity-verified offer (alert-eligible, given the other checks). */
export const DEFAULT_MIN_VERIFIED_SCORE = 85;

export type MatchBasis = keyof typeof MATCH_SCORES | "NONE";

export interface MatchEvaluation {
  score: number;
  basis: MatchBasis;
  /** Kept as an offer of this product. */
  accepted: boolean;
  /** Reason (Dutch, shown in the dashboard) when not accepted. */
  rejectionReason?: string;
  /** Variant/identifier conflicts found (any conflict means rejection). */
  conflicts: string[];
}

/**
 * Score an offer against the target product. A score alone is not enough: conflicting
 * identifiers, variants (capacity, size, colour, tier, pack size), accessories and a
 * different condition always lead to rejection.
 */
export function evaluateMatch(target: ProductTarget, offer: DiscoveredOffer): MatchEvaluation {
  const conflicts: string[] = [];
  const reject = (reason: string, score = 0, basis: MatchBasis = "NONE"): MatchEvaluation => ({
    score,
    basis,
    accepted: false,
    rejectionReason: reason,
    conflicts,
  });

  // 1. Identifiers.
  let gtin = compareGtin(target.ean, offer.ean);
  if (gtin === "UNKNOWN" && target.ean) {
    const inTitle = findGtinsInText(offer.title);
    if (inTitle.length > 0)
      gtin = inTitle.some((g) => compareGtin(target.ean, g) === "MATCH") ? "MATCH" : "CONFLICT";
  }
  if (gtin === "CONFLICT") {
    conflicts.push(`EAN: ${target.ean} ≠ ${offer.ean ?? "andere EAN in titel"}`);
    return reject("Tegenstrijdige EAN/GTIN");
  }
  const model = compareModel([target.model, target.mpn], offer);
  if (model === "CONFLICT") {
    conflicts.push(`model: ${target.model ?? target.mpn} ≠ ${offer.model ?? offer.mpn}`);
    return reject("Tegenstrijdig modelnummer");
  }

  // 2. Variants (compare against the target's own description).
  const targetText = [target.name, target.model].filter(Boolean).join(" ");
  const variant = detectVariantConflicts(
    extractVariantAttributes(targetText),
    extractVariantAttributes(offer.title),
  );
  if (variant.conflicts.length > 0) {
    conflicts.push(...variant.conflicts);
    return reject(`Andere productvariant (${variant.conflicts.join("; ")})`);
  }
  if (looksLikeAccessory(offer.title, target.name))
    return reject("Accessoire, niet het product zelf");

  // 3. Condition: explicit offer condition, else what the title says; default NEW.
  const condition = offer.condition ?? detectConditionInText(offer.title) ?? "NEW";
  if (condition !== target.condition) {
    return reject(`Andere staat (${condition} in plaats van ${target.condition})`);
  }

  // 4. Score.
  const similarity = nameSimilarity(target.name, offer.title);
  const brandOk = brandInTitle(target.brand, offer.title, offer.brand);
  let basis: MatchBasis;
  if (gtin === "MATCH") basis = "EXACT_GTIN";
  else if (model === "EXACT") basis = "EXACT_MODEL";
  else if (model === "IN_TITLE" && (brandOk || !target.brand)) basis = "BRAND_MODEL_ATTRIBUTES";
  else if (similarity >= 0.8 && (brandOk || !target.brand)) basis = "NAME_ATTRIBUTES";
  else if (similarity >= 0.5) basis = "NAME_ONLY";
  else return reject("Geen overeenkomst met het product");

  const score = MATCH_SCORES[basis];
  if (score < MIN_ACCEPT_SCORE)
    return reject("Alleen naamovereenkomst: onvoldoende zekerheid", score, basis);
  return { score, basis, accepted: true, conflicts };
}
