import { normalizeMoney } from "@pricewatch/shared";

/**
 * Parse a price as written on European shop pages and in feeds into a two-decimal string.
 * Handles "1.299,99 €", "€ 1,299.99", "1 299,99 EUR", "1299.-", "199,-", "199.99 EUR"
 * and numbers from JSON-LD. Returns null when the price is ambiguous or invalid:
 * an unparseable price is never guessed.
 */
export function parsePrice(input: unknown): string | null {
  if (typeof input === "number") {
    if (!Number.isFinite(input) || input < 0) return null;
    // JSON numbers: use the shortest round-trip representation, then validate decimals.
    return normalizeMoney(input);
  }
  if (typeof input !== "string") return null;

  let s = input
    .replace(/\u00a0|\u202f/g, " ")
    .replace(/(eur|euro|€)/gi, "")
    .trim();
  // Empty, negative or a range like "10 - 20" (ambiguous): no price.
  if (!s || s.startsWith("-") || /\d\s*-\s*\d/.test(s)) return null;
  s = s.replace(/[,.]\s*-+$/, ""); // "199,-" / "1299.-"
  s = s.replace(/\s+/g, " ");
  if (!/^\d[\d .,']*$/.test(s)) return null;
  s = s.replace(/[ ']/g, "");

  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  let intPart: string;
  let frac = "";
  if (lastComma >= 0 && lastDot >= 0) {
    // Both separators: the last one is the decimal separator.
    const decIdx = Math.max(lastComma, lastDot);
    const thousandsSep = decIdx === lastComma ? "." : ",";
    intPart = s.slice(0, decIdx);
    frac = s.slice(decIdx + 1);
    if (!validThousands(intPart, thousandsSep)) return null;
    intPart = intPart.split(thousandsSep).join("");
  } else if (lastComma >= 0 || lastDot >= 0) {
    const sep = lastComma >= 0 ? "," : ".";
    const pieces = s.split(sep);
    const last = pieces[pieces.length - 1]!;
    if (pieces.length === 2 && last.length <= 2) {
      intPart = pieces[0]!;
      frac = last;
    } else if (pieces.length >= 2 && last.length === 3 && validThousands(s, sep)) {
      // "1.299" / "1,299" with exactly 3 digits after the separator: thousands grouping.
      intPart = pieces.join("");
    } else {
      return null;
    }
  } else {
    intPart = s;
  }
  if (!/^\d+$/.test(intPart) || !/^\d{0,2}$/.test(frac)) return null;
  return normalizeMoney(frac ? `${intPart}.${frac}` : intPart);
}

function validThousands(intPart: string, sep: string): boolean {
  const groups = intPart.split(sep);
  if (groups.length === 1) return /^\d+$/.test(intPart);
  return /^\d{1,3}$/.test(groups[0]!) && groups.slice(1).every((g) => /^\d{3}$/.test(g));
}

/** Currency code from a symbol or ISO code ("€", "EUR"); undefined when not stated. */
export function parseCurrency(input: unknown): string | undefined {
  if (typeof input !== "string") return undefined;
  const s = input.trim().toUpperCase();
  if (s === "€" || s === "EUR" || s === "EURO") return "EUR";
  return /^[A-Z]{3}$/.test(s) ? s : undefined;
}
