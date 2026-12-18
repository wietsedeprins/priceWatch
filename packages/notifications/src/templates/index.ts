import {
  appLink,
  escapeHtml,
  formatDate,
  formatDateTime,
  formatEuro,
  formatPercent,
} from "../format.js";
import { detailsTable, layout, textFooter, type RenderedEmail } from "./layout.js";

export type { RenderedEmail } from "./layout.js";

export type AlertRuleType =
  "BELOW_THRESHOLD" | "EQUALS_THRESHOLD" | "PERCENTAGE_DROP" | "NEW_LOWEST_PRICE" | "NEW_OFFER";

const RULE_TITLES: Record<AlertRuleType, string> = {
  BELOW_THRESHOLD: "Prijs onder je drempel",
  EQUALS_THRESHOLD: "Prijsdrempel bereikt",
  PERCENTAGE_DROP: "Prijsdaling",
  NEW_LOWEST_PRICE: "Nieuwe laagste prijs",
  NEW_OFFER: "Nieuw aanbod",
};

export interface PriceAlertData {
  alertId: string;
  productName: string;
  ruleType: AlertRuleType;
  /** One-line Dutch description from the price engine. */
  message: string;
  observedPrice: string;
  thresholdPrice?: string | null;
  referencePrice?: string | null;
  changePercent?: string | null;
  retailer?: string | null;
  country?: string | null;
  offerUrl?: string | null;
  createdAt: Date;
}

export interface TemplateContext {
  /** Public app URL (links in mails and push notifications). */
  appUrl: string;
  timeZone?: string;
}

export const alertPath = (alertId: string) => `/alerts?alert=${encodeURIComponent(alertId)}`;
export const SETTINGS_PATH = "/meldingen";

/** E-mail for a price alert. The offer link is only included for http(s) URLs. */
export function renderPriceAlert(data: PriceAlertData, ctx: TemplateContext): RenderedEmail {
  const title = RULE_TITLES[data.ruleType];
  const settingsUrl = appLink(ctx.appUrl, SETTINGS_PATH);
  const detailUrl = appLink(ctx.appUrl, alertPath(data.alertId));
  const offerUrl = data.offerUrl && /^https?:\/\//i.test(data.offerUrl) ? data.offerUrl : null;
  const rows: [string, string][] = [["Totaalprijs", escapeHtml(formatEuro(data.observedPrice))]];
  if (data.thresholdPrice) rows.push(["Jouw drempel", escapeHtml(formatEuro(data.thresholdPrice))]);
  if (data.referencePrice) rows.push(["Vorige prijs", escapeHtml(formatEuro(data.referencePrice))]);
  if (data.changePercent) rows.push(["Wijziging", escapeHtml(formatPercent(data.changePercent))]);
  if (data.retailer) {
    const shop = `${data.retailer}${data.country ? ` (${data.country})` : ""}`;
    rows.push([
      "Winkel",
      offerUrl
        ? `<a href="${escapeHtml(offerUrl)}" style="color:#0f172a">${escapeHtml(shop)}</a>`
        : escapeHtml(shop),
    ]);
  }
  rows.push(["Tijdstip", escapeHtml(formatDateTime(data.createdAt, ctx.timeZone))]);

  const subject = `${title}: ${data.productName} voor ${formatEuro(data.observedPrice)}`;
  const html = layout({
    preheader: data.message,
    heading: `${title}: ${data.productName}`,
    bodyHtml: `<p style="margin:0 0 8px 0">${escapeHtml(data.message)}.</p>${detailsTable(rows)}<p style="margin:12px 0 0 0;font-size:13px;color:#64748b">Totaalprijs inclusief btw en verzending naar België.</p>`,
    action: {
      label: offerUrl ? "Bekijk het aanbod" : "Bekijk in PriceWatch",
      url: offerUrl ?? detailUrl,
    },
    settingsUrl,
  });
  const text = [
    `${title}: ${data.productName}`,
    "",
    `${data.message}.`,
    "",
    ...rows.map(([label]) => label).map((label, i) => `${label}: ${stripTags(rows[i]![1])}`),
    "",
    "Totaalprijs inclusief btw en verzending naar België.",
    offerUrl ? `Aanbod: ${offerUrl}` : null,
    `Details: ${detailUrl}`,
  ]
    .filter((l): l is string => l !== null)
    .join("\n");
  return { subject, html, text: text + textFooter(settingsUrl) };
}

export interface DailyReportProduct {
  name: string;
  bestTotalPrice: string | null;
  changePercent: string | null;
  lowestEver: string | null;
  retailer?: string | null;
  /** Last check status: COMPLETED, PARTIAL, FAILED, RUNNING or null (no check today). */
  status: string | null;
}

export interface DailyReportData {
  /** Local calendar day (YYYY-MM-DD). */
  date: string;
  products: DailyReportProduct[];
  alertsToday: number;
}

const STATUS_LABELS: Record<string, string> = {
  COMPLETED: "OK",
  PARTIAL: "Gedeeltelijk",
  FAILED: "Mislukt",
  RUNNING: "Bezig",
};

export function renderDailyReport(data: DailyReportData, ctx: TemplateContext): RenderedEmail {
  const settingsUrl = appLink(ctx.appUrl, SETTINGS_PATH);
  const day = formatDate(data.date);
  const price = (p: DailyReportProduct) =>
    p.bestTotalPrice ? formatEuro(p.bestTotalPrice) : "Geen geldige prijs";
  const rowsHtml = data.products
    .map(
      (p) => `<tr>
  <td style="padding:8px 8px 8px 0;border-bottom:1px solid #e2e8f0">${escapeHtml(p.name)}${p.retailer ? `<br><span style="font-size:13px;color:#64748b">${escapeHtml(p.retailer)}</span>` : ""}</td>
  <td style="padding:8px 0;border-bottom:1px solid #e2e8f0;text-align:right;white-space:nowrap;font-weight:600">${escapeHtml(price(p))}${p.changePercent ? `<br><span style="font-size:13px;font-weight:400;color:${p.changePercent.startsWith("-") ? "#15803d" : "#64748b"}">${escapeHtml(formatPercent(p.changePercent))}</span>` : ""}</td>
  <td style="padding:8px 0 8px 8px;border-bottom:1px solid #e2e8f0;text-align:right;font-size:13px;color:#64748b">${escapeHtml(p.status ? (STATUS_LABELS[p.status] ?? p.status) : "Niet gecontroleerd")}</td>
</tr>`,
    )
    .join("");
  const summary =
    data.alertsToday === 1
      ? "Vandaag was er 1 prijsalert."
      : `Vandaag waren er ${data.alertsToday} prijsalerts.`;
  const html = layout({
    preheader: `${data.products.length} producten gecontroleerd. ${summary}`,
    heading: `Dagrapport ${day}`,
    bodyHtml: `<p style="margin:0 0 12px 0">${escapeHtml(summary)}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;font-size:15px">${rowsHtml || `<tr><td style="color:#64748b">Geen actieve producten.</td></tr>`}</table>
<p style="margin:12px 0 0 0;font-size:13px;color:#64748b">Beste totaalprijs inclusief verzending naar België; enkel geverifieerde aanbiedingen.</p>`,
    action: { label: "Open het dashboard", url: appLink(ctx.appUrl, "/") },
    settingsUrl,
  });
  const text = [
    `Dagrapport ${day}`,
    "",
    summary,
    "",
    ...data.products.map(
      (p) =>
        `- ${p.name}: ${price(p)}${p.changePercent ? ` (${formatPercent(p.changePercent)})` : ""}${p.status ? ` [${STATUS_LABELS[p.status] ?? p.status}]` : " [Niet gecontroleerd]"}`,
    ),
  ].join("\n");
  return { subject: `PriceWatch dagrapport - ${day}`, html, text: text + textFooter(settingsUrl) };
}

export interface SystemErrorData {
  title: string;
  detail: string;
  occurredAt: Date;
}

export function renderSystemError(data: SystemErrorData, ctx: TemplateContext): RenderedEmail {
  const settingsUrl = appLink(ctx.appUrl, SETTINGS_PATH);
  const when = formatDateTime(data.occurredAt, ctx.timeZone);
  const html = layout({
    preheader: data.title,
    heading: `Systeemfout: ${data.title}`,
    bodyHtml: `<p style="margin:0 0 8px 0">${escapeHtml(data.detail)}</p>${detailsTable([["Tijdstip", escapeHtml(when)]])}`,
    action: { label: "Open het dashboard", url: appLink(ctx.appUrl, "/") },
    settingsUrl,
  });
  const text = `Systeemfout: ${data.title}\n\n${data.detail}\n\nTijdstip: ${when}`;
  return {
    subject: `PriceWatch systeemfout: ${data.title}`,
    html,
    text: text + textFooter(settingsUrl),
  };
}

export function renderTestNotification(sentAt: Date, ctx: TemplateContext): RenderedEmail {
  const settingsUrl = appLink(ctx.appUrl, SETTINGS_PATH);
  const when = formatDateTime(sentAt, ctx.timeZone);
  const html = layout({
    preheader: "Je e-mailmeldingen werken.",
    heading: "Testmelding",
    bodyHtml: `<p style="margin:0">Je e-mailmeldingen werken. Verzonden op ${escapeHtml(when)}.</p>`,
    settingsUrl,
  });
  return {
    subject: "PriceWatch testmelding",
    html,
    text:
      `Testmelding\n\nJe e-mailmeldingen werken. Verzonden op ${when}.` + textFooter(settingsUrl),
  };
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

// ---------------------------------------------------------------- push payloads

/**
 * Minimal Web Push payload: no e-mail addresses, offer URLs or other personal data; the
 * service worker opens an app-relative URL. Kept well under the 4 KB push limit.
 */
export interface PushPayload {
  title: string;
  body: string;
  /** App-relative path. */
  url: string;
  /** Notifications with the same tag replace each other on the device. */
  tag: string;
  alertId?: string;
}

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function pushForPriceAlert(data: PriceAlertData): PushPayload {
  return {
    title: truncate(`${RULE_TITLES[data.ruleType]}: ${data.productName}`, 80),
    body: truncate(data.message, 160),
    url: alertPath(data.alertId),
    tag: `alert-${data.alertId}`,
    alertId: data.alertId,
  };
}

export function pushForSystemError(data: SystemErrorData): PushPayload {
  return {
    title: truncate(`Systeemfout: ${data.title}`, 80),
    body: truncate(data.detail, 160),
    url: "/",
    tag: "system-error",
  };
}

export function pushForTest(): PushPayload {
  return {
    title: "PriceWatch testmelding",
    body: "Pushmeldingen werken op dit toestel.",
    url: SETTINGS_PATH,
    tag: "test",
  };
}
