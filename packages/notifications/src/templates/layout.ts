import { escapeHtml } from "../format.js";

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

export interface LayoutParts {
  /** Hidden preview line shown by mail clients. */
  preheader: string;
  heading: string;
  /** Pre-escaped HTML blocks. */
  bodyHtml: string;
  action?: { label: string; url: string };
  /** Link to the notification settings (shown in the footer). */
  settingsUrl: string;
}

/**
 * Responsive, client-safe HTML layout: tables, inline styles, max width 600 px, no
 * external images or scripts. Every dynamic value must be escaped by the caller.
 */
export function layout(parts: LayoutParts): string {
  const action = parts.action
    ? `<tr><td style="padding:8px 0 24px 0">
         <a href="${escapeHtml(parts.action.url)}" style="display:inline-block;background:#0f172a;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600">${escapeHtml(parts.action.label)}</a>
       </td></tr>`
    : "";
  return `<!DOCTYPE html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(parts.heading)}</title>
<style>
  @media (max-width: 620px) { .container { width: 100% !important; } .pad { padding: 16px !important; } }
</style>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#0f172a">
<span style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(parts.preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9">
<tr><td align="center" style="padding:24px 8px">
  <table role="presentation" class="container" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:600px;background:#ffffff;border-radius:12px">
    <tr><td class="pad" style="padding:24px 32px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr><td style="font-size:14px;color:#64748b;padding-bottom:8px">PriceWatch</td></tr>
        <tr><td style="font-size:22px;font-weight:700;padding-bottom:16px">${escapeHtml(parts.heading)}</td></tr>
        <tr><td style="font-size:16px;line-height:1.5;padding-bottom:16px">${parts.bodyHtml}</td></tr>
        ${action}
        <tr><td style="font-size:12px;color:#64748b;border-top:1px solid #e2e8f0;padding-top:16px">
          Je ontvangt dit bericht omdat je meldingen hebt ingeschakeld in PriceWatch.
          <a href="${escapeHtml(parts.settingsUrl)}" style="color:#64748b">Meldingen beheren</a>
        </td></tr>
      </table>
    </td></tr>
  </table>
</td></tr>
</table>
</body>
</html>`;
}

/** Simple key/value table rows (values pre-escaped). */
export function detailsTable(rows: [label: string, valueHtml: string][]): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin-top:8px">${rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:6px 12px 6px 0;color:#64748b;white-space:nowrap;vertical-align:top">${escapeHtml(label)}</td><td style="padding:6px 0;font-weight:600">${value}</td></tr>`,
    )
    .join("")}</table>`;
}

export function textFooter(settingsUrl: string): string {
  return `\n--\nPriceWatch - meldingen beheren: ${settingsUrl}\n`;
}
