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
