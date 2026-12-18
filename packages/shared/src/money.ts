import { z } from "zod";

const MONEY_PATTERN = /^(0|[1-9]\d{0,9})(\.\d{1,2})?$/;

/**
 * Normalise a money amount to a fixed two-decimal string ("199.9" -> "199.90")
 * without floating point arithmetic. Numbers are accepted for API convenience
 * (e.g. MCP clients send JSON numbers) and converted via their string form.
 * Returns null when the value is not a valid non-negative amount with <= 2 decimals.
 */
export function normalizeMoney(input: string | number): string | null {
  let str: string;
  if (typeof input === "number") {
    if (!Number.isFinite(input)) return null;
    str = String(input);
    if (/e/i.test(str)) return null; // exponent notation: too large/small to be a price
  } else {
    str = input.trim().replace(",", ".");
  }
  if (!MONEY_PATTERN.test(str)) return null;
  const [intPart, frac = ""] = str.split(".") as [string, string?];
  return `${intPart}.${(frac ?? "").padEnd(2, "0")}`;
}

/** Zod schema: positive money amount -> normalised string. */
export const moneySchema = z.union([z.string(), z.number()]).transform((value, ctx) => {
  const normalized = normalizeMoney(value);
  if (normalized === null) {
    ctx.addIssue({ code: "custom", message: "Ongeldig bedrag (max. 2 decimalen, niet negatief)" });
    return z.NEVER;
  }
  return normalized;
});

export const positiveMoneySchema = moneySchema.refine((v) => v !== "0.00", {
  message: "Bedrag moet groter zijn dan 0",
});

/** Percentage 0 < p <= 100 with up to 2 decimals, normalised to a string. */
export const percentageSchema = moneySchema.refine(
  (v) => v !== "0.00" && Number(v.replace(".", "")) <= 10000,
  { message: "Percentage moet tussen 0 en 100 liggen" },
);

/**
 * Exact money arithmetic on normalised two-decimal strings, via integer cents (BigInt).
 * Never use floating point for prices.
 */
export function moneyToCents(amount: string): bigint {
  const normalized = normalizeMoney(amount);
  if (normalized === null) throw new RangeError(`Invalid money amount: ${amount}`);
  return BigInt(normalized.replace(".", ""));
}

export function centsToMoney(cents: bigint): string {
  if (cents < 0n) throw new RangeError("Negative money amount");
  const s = cents.toString().padStart(3, "0");
  return `${s.slice(0, -2)}.${s.slice(-2)}`;
}

/** Sum of money amounts, e.g. addMoney("199.99", "4.95") === "204.94". */
export function addMoney(...amounts: string[]): string {
  return centsToMoney(amounts.reduce((acc, a) => acc + moneyToCents(a), 0n));
}

/** -1, 0 or 1, like a comparator. */
export function compareMoney(a: string, b: string): -1 | 0 | 1 {
  const ca = moneyToCents(a);
  const cb = moneyToCents(b);
  return ca < cb ? -1 : ca > cb ? 1 : 0;
}
