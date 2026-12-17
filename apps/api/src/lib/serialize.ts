import type { Prisma } from "@pricewatch/database";

/** Money/percentages leave the API as fixed two-decimal strings (never floats). */
export function decimalToString(value: Prisma.Decimal | null | undefined): string | null {
  return value == null ? null : value.toFixed(2);
}

export function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}
