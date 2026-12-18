import { compactCode, normalizeText, tokenize } from "../util/text.js";

export type ModelComparison = "EXACT" | "IN_TITLE" | "CONFLICT" | "UNKNOWN";

/**
 * Compare the target model / manufacturer part number with an offer.
 * - EXACT: a structured model/MPN field on the offer equals the target (ignoring case,
 *   spaces and punctuation).
 * - IN_TITLE: the model code appears as a whole code in the offer title.
 * - CONFLICT: the offer states a different model/MPN that is not a regional suffix variant.
 */
export function compareModel(
  targetCodes: (string | undefined)[],
  offer: { model?: string; mpn?: string; title: string },
): ModelComparison {
  const targets = uniqueCodes(targetCodes);
  if (targets.length === 0) return "UNKNOWN";
  const offerCodes = uniqueCodes([offer.model, offer.mpn]);

  for (const t of targets) {
    if (offerCodes.some((o) => o === t)) return "EXACT";
  }
  // A different structured model code on the offer is a conflict, unless one code extends
  // the other (e.g. colour/region suffix "WH1000XM5B"); such suffix variants are judged by
  // the variant detector (colour, tier words like Pro/Max, capacities).
  if (
    offerCodes.length > 0 &&
    !offerCodes.some((o) => targets.some((t) => o.startsWith(t) || t.startsWith(o)))
  ) {
    // Codes that look like names rather than part numbers (no digit) are not reliable.
    if (offerCodes.every((o) => /\d/.test(o)) && targets.some((t) => /\d/.test(t)))
      return "CONFLICT";
  }
  for (const t of targets) {
    if (codeInTitle(t, offer.title)) return "IN_TITLE";
  }
  return "UNKNOWN";
}

function uniqueCodes(values: (string | undefined)[]): string[] {
  const out = new Set<string>();
  for (const v of values) {
    if (!v) continue;
    const c = compactCode(v);
    if (c.length >= 3) out.add(c);
  }
  return [...out];
}

/**
 * Whether a compact model code occurs in the title as a whole code: "WH1000XM5" matches
 * "Sony WH-1000XM5 zwart" but not "Sony WH-1000XM50" (a different model).
 */
export function codeInTitle(code: string, title: string): boolean {
  const tokens = tokenize(title);
  // Join runs of consecutive tokens and compare: handles "WH-1000XM5", "WH 1000 XM5".
  for (let i = 0; i < tokens.length; i++) {
    let acc = "";
    for (let j = i; j < Math.min(tokens.length, i + 4); j++) {
      acc += tokens[j]!.toUpperCase();
      if (acc === code) return true;
      if (acc.length >= code.length) break;
    }
  }
  return false;
}

/** Share of the target's significant name tokens present in the offer title (0..1). */
export function nameSimilarity(targetName: string, title: string): number {
  const stop = new Set([
    "de",
    "het",
    "een",
    "le",
    "la",
    "les",
    "der",
    "die",
    "das",
    "the",
    "and",
    "en",
    "et",
    "und",
    "met",
    "avec",
    "mit",
    "voor",
    "pour",
    "fur",
  ]);
  const target = [...new Set(tokenize(targetName).filter((t) => t.length > 1 && !stop.has(t)))];
  if (target.length === 0) return 0;
  const titleTokens = new Set(tokenize(title));
  const compactTitle = compactCode(title);
  const hits = target.filter(
    (t) => titleTokens.has(t) || (t.length >= 4 && compactTitle.includes(t.toUpperCase())),
  );
  return hits.length / target.length;
}

export function brandInTitle(
  brand: string | undefined,
  title: string,
  offerBrand?: string,
): boolean {
  if (!brand) return false;
  const b = normalizeText(brand);
  if (offerBrand && normalizeText(offerBrand) === b) return true;
  return ` ${normalizeText(title)} `.includes(` ${b} `) || normalizeText(title).startsWith(b);
}
