import { centsToMoney, moneyToCents } from "@pricewatch/shared";

/** Percentages are handled as integer hundredths ("12.50" -> 1250n). */
export function percentToHundredths(percentage: string): bigint {
  return moneyToCents(percentage);
}

/**
 * Signed relative change from `previous` to `current` in percent, two decimals, rounded
 * half away from zero, computed with integers only ("200.00" -> "150.00" gives "-25.00").
 * Null when there is no previous price or it is zero.
 */
export function percentChange(previous: string, current: string): string | null {
  const prev = moneyToCents(previous);
  if (prev === 0n) return null;
  const diff = moneyToCents(current) - prev;
  const negative = diff < 0n;
  const abs = negative ? -diff : diff;
  // hundredths of a percent = diff / prev * 100 * 100, rounded half up on the absolute value
  const hundredths = (abs * 10000n * 2n + prev) / (prev * 2n);
  if (hundredths === 0n) return "0.00";
  return `${negative ? "-" : ""}${centsToMoney(hundredths)}`;
}

/** True when `current` is at least `percentage` percent below `previous` (exact). */
export function droppedByAtLeast(previous: string, current: string, percentage: string): boolean {
  const prev = moneyToCents(previous);
  const cur = moneyToCents(current);
  if (prev === 0n || cur >= prev) return false;
  return (prev - cur) * 10000n >= percentToHundredths(percentage) * prev;
}

/** Smallest amount of a list (null when empty). */
export function minMoney(amounts: Iterable<string>): string | null {
  let best: bigint | null = null;
  for (const a of amounts) {
    const c = moneyToCents(a);
    if (best === null || c < best) best = c;
  }
  return best === null ? null : centsToMoney(best);
}
