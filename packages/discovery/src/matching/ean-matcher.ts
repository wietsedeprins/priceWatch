import { isValidGtin, normalizeGtin } from "@pricewatch/shared";

/** GTIN normalised to 14 digits (EAN-8/UPC-A/EAN-13 are zero-padded), or null if invalid. */
export function toGtin14(value: string | undefined): string | null {
  if (!value) return null;
  const v = normalizeGtin(value);
  if (!isValidGtin(v)) return null;
  return v.padStart(14, "0");
}

export type GtinComparison = "MATCH" | "CONFLICT" | "UNKNOWN";

/**
 * Compare the target EAN/GTIN with an offer's identifier.
 * UPC-A 012345678905 and EAN-13 0012345678905 are the same GTIN.
 * An invalid identifier on the offer is treated as absent, not as a conflict.
 */
export function compareGtin(target: string | undefined, offer: string | undefined): GtinComparison {
  const a = toGtin14(target);
  const b = toGtin14(offer);
  if (!a || !b) return "UNKNOWN";
  return a === b ? "MATCH" : "CONFLICT";
}

/** All valid GTIN-like digit runs found in free text (e.g. a title "... EAN 8712345678906"). */
export function findGtinsInText(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?<!\d)(\d{8}|\d{12,14})(?!\d)/g)) {
    const g = toGtin14(m[1]);
    if (g) out.add(g);
  }
  return [...out];
}
