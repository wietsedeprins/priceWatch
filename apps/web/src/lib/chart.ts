import type { Country } from "./format";

export interface PricePoint {
  date: string;
  country: Country;
  bestTotalPrice: string;
}

export type ChartRow = { date: string } & Partial<Record<Country | "best", number>>;

/** Cents as an exact integer, then to a number for plotting only (never for storage or comparison). */
const toNumber = (money: string): number => {
  const [int = "0", frac = ""] = money.split(".");
  return (Number(int) * 100 + Number(frac.padEnd(2, "0").slice(0, 2))) / 100;
};

/**
 * Pivot the API series (one point per day and country) into chart rows:
 * one row per day with a value per country and the overall best of that day.
 */
export function toChartRows(points: PricePoint[]): ChartRow[] {
  const byDate = new Map<string, ChartRow>();
  for (const p of points) {
    const row = byDate.get(p.date) ?? { date: p.date };
    const value = toNumber(p.bestTotalPrice);
    row[p.country] = value;
    row.best = row.best === undefined ? value : Math.min(row.best, value);
    byDate.set(p.date, row);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Countries that actually have data, in a fixed order (stable colours). */
export function seriesCountries(points: PricePoint[]): Country[] {
  const present = new Set(points.map((p) => p.country));
  return (["BE", "NL", "DE", "FR"] as const).filter((c) => present.has(c));
}
