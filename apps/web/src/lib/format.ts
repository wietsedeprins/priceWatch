/** Display helpers (Dutch, EUR). Amounts arrive as decimal strings and are never parsed to floats for storage. */

export const COUNTRIES = ["BE", "NL", "DE", "FR"] as const;
export type Country = (typeof COUNTRIES)[number];

export const COUNTRY_LABELS: Record<Country, string> = {
  BE: "België",
  NL: "Nederland",
  DE: "Duitsland",
  FR: "Frankrijk",
};

export const RULE_LABELS: Record<string, string> = {
  BELOW_THRESHOLD: "Onder drempel",
  EQUALS_THRESHOLD: "Drempel bereikt",
  PERCENTAGE_DROP: "Prijsdaling (%)",
  NEW_LOWEST_PRICE: "Nieuwe laagste prijs",
  NEW_OFFER: "Nieuw aanbod",
};

export const CHECK_STATUS: Record<string, string> = {
  PENDING: "Wachtend",
  RUNNING: "Bezig",
  COMPLETED: "Voltooid",
  PARTIAL: "Gedeeltelijk",
  FAILED: "Mislukt",
};

export const ALERT_STATUS: Record<string, string> = {
  PENDING: "Wachtend",
  SENT: "Verstuurd",
  PARTIAL: "Gedeeltelijk verstuurd",
  FAILED: "Niet verstuurd",
  RESOLVED: "Afgehandeld",
};

/** "1299.5" -> "€ 1.299,50" (string formatting, no float rounding). */
export function euro(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const negative = value.startsWith("-");
  const [int = "0", frac = ""] = value.replace(/^-/, "").split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negative ? "−" : ""}€ ${grouped},${frac.padEnd(2, "0").slice(0, 2)}`;
}

export function percent(value: string | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const sign = value.startsWith("-") ? "−" : Number(value) > 0 ? "+" : "";
  return `${sign}${value.replace(/^-/, "").replace(".", ",")}%`;
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("nl-BE", {
    timeZone: "Europe/Brussels",
    dateStyle: "short",
    timeStyle: "short",
  });
}

export function shortDate(isoDate: string): string {
  const [, m, d] = isoDate.split("-");
  return `${d}/${m}`;
}

/** Only http(s) links are rendered as links (never javascript: or data:). */
export const isWebUrl = (url: string | null | undefined): url is string =>
  typeof url === "string" && /^https?:\/\//i.test(url);
