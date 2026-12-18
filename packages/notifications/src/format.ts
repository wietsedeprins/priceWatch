/** Escape text for HTML element content and attribute values. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * "1299.5" / "1299.50" -> "€ 1.299,50" (nl-BE), using string operations only: money stays
 * a decimal string and is never converted to a float.
 */
export function formatEuro(amount: string): string {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(amount.trim());
  if (!match) return amount;
  const int = match[1]!.replace(/^0+(?=\d)/, "");
  const frac = (match[2] ?? "").padEnd(2, "0");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `€ ${grouped},${frac}`;
}

/** "-8.33" -> "-8,33%", "12.00" -> "+12,00%". */
export function formatPercent(value: string): string {
  const signed = value.startsWith("-") || value === "0.00" ? value : `+${value}`;
  return `${signed.replace(".", ",")}%`;
}

const DATE_TIME = new Intl.DateTimeFormat("nl-BE", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "Europe/Brussels",
});
const DATE = new Intl.DateTimeFormat("nl-BE", { dateStyle: "full", timeZone: "UTC" });

export function formatDateTime(value: Date, timeZone = "Europe/Brussels"): string {
  if (timeZone === "Europe/Brussels") return DATE_TIME.format(value);
  return new Intl.DateTimeFormat("nl-BE", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone,
  }).format(value);
}

/** A calendar day "2027-03-28" -> "zondag 28 maart 2027". */
export function formatDate(isoDate: string): string {
  return DATE.format(new Date(`${isoDate}T12:00:00Z`));
}

/** Join an app-relative path to the public app URL. */
export function appLink(appUrl: string, path: string): string {
  return new URL(path, appUrl.endsWith("/") ? appUrl : `${appUrl}/`).toString();
}
