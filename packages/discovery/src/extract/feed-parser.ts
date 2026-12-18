import { XMLParser } from "fast-xml-parser";
import { parseCurrency, parsePrice } from "../pricing/price-extractor.js";
import { decodeHtmlEntities } from "../util/text.js";
import type { ExtractedProduct } from "./types.js";

/**
 * Product feeds in the Google Merchant Center format, as published by many retailers:
 * RSS 2.0 / Atom XML with `g:` attributes, or tab-separated text with a header row.
 * Shipping is only taken from explicit entries for country BE.
 */
export function parseProductFeed(content: string, now: Date = new Date()): ExtractedProduct[] {
  const trimmed = content.replace(/^\uFEFF/, "").trimStart();
  return trimmed.startsWith("<") ? parseXmlFeed(trimmed, now) : parseTsvFeed(trimmed, now);
}

type Item = Record<string, unknown>;

function str(v: unknown): string | undefined {
  if (v == null) return undefined;
  if (typeof v === "string" || typeof v === "number") {
    const s = decodeHtmlEntities(String(v)).trim();
    return s || undefined;
  }
  if (typeof v === "object" && "#text" in (v as Item)) return str((v as Item)["#text"]);
  if (Array.isArray(v)) return str(v[0]);
  return undefined;
}

function parseXmlFeed(xml: string, now: Date): ExtractedProduct[] {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@",
    removeNSPrefix: true,
    processEntities: true,
    htmlEntities: false,
    // Entity expansion is limited by the parser; no DTDs are processed.
    isArray: (name) => ["item", "entry", "shipping", "link"].includes(name),
  });
  const doc = parser.parse(xml) as Item;
  const rss = doc.rss as Item | undefined;
  const channel = rss?.channel as Item | undefined;
  const items = ((channel?.item as Item[] | undefined) ??
    ((doc.feed as Item | undefined)?.entry as Item[] | undefined) ??
    []) as Item[];
  return items
    .map((item) => toProduct(normalizeXmlItem(item), now))
    .filter((p): p is ExtractedProduct => p !== null);
}

/** Flatten an XML item into the attribute map used by TSV feeds. */
function normalizeXmlItem(item: Item): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(item)) {
    if (key === "link") {
      const links = value as unknown[];
      const first = links[0];
      out.link =
        typeof first === "object" && first !== null
          ? ((first as Item)["@href"] ?? str(first))
          : str(first);
    } else if (key === "shipping") {
      out.shipping = (value as Item[]).map((s) => ({
        country: str(s.country),
        price: str(s.price),
        service: str(s.service),
      }));
    } else {
      out[key] =
        typeof value === "object" && value !== null && !Array.isArray(value)
          ? (str(value) ?? value)
          : value;
    }
  }
  return out;
}

function parseTsvFeed(text: string, now: Date): ExtractedProduct[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const header = lines[0]!.split("\t").map((h) => h.trim().toLowerCase().replace(/^g:/, ""));
  return lines.slice(1).flatMap((line) => {
    const cells = line.split("\t");
    const row: Record<string, unknown> = {};
    header.forEach((h, i) => {
      if (cells[i] !== undefined && cells[i]!.trim() !== "") row[h] = cells[i]!.trim();
    });
    // TSV shipping: "BE:::4.95 EUR,NL:::5.95 EUR" (country:region:service:price).
    if (typeof row.shipping === "string") {
      row.shipping = (row.shipping as string).split(",").map((entry) => {
        const [country, , service, price] = entry.split(":");
        return { country: country?.trim(), service: service?.trim(), price: price?.trim() };
      });
    }
    const p = toProduct(row, now);
    return p ? [p] : [];
  });
}

/** "199.99 EUR" / "199,99 EUR" / "EUR 199.99" -> amount + currency. */
function priceWithCurrency(v: unknown): { price: string; currency?: string } | null {
  const s = str(v);
  if (!s) return null;
  const currencyMatch = s.match(/\b([A-Z]{3})\b|€/);
  const currency = parseCurrency(currencyMatch?.[0]);
  const price = parsePrice(s.replace(/\b[A-Z]{3}\b/, "").trim());
  if (!price) return null;
  return currency ? { price, currency } : { price };
}

function saleActive(effective: string | undefined, now: Date): boolean {
  if (!effective) return true;
  const [from, to] = effective.split("/");
  const start = from ? Date.parse(from) : NaN;
  const end = to ? Date.parse(to) : NaN;
  if (!Number.isNaN(start) && now.getTime() < start) return false;
  if (!Number.isNaN(end) && now.getTime() > end) return false;
  return true;
}

function toProduct(row: Record<string, unknown>, now: Date): ExtractedProduct | null {
  const title = str(row.title);
  const link = str(row.link);
  if (!title || !link) return null;
  const p: ExtractedProduct = { title, url: link };

  const regular = priceWithCurrency(row.price);
  const sale = saleActive(str(row.sale_price_effective_date), now)
    ? priceWithCurrency(row.sale_price)
    : null;
  const chosen = sale ?? regular;
  if (chosen) {
    p.productPrice = chosen.price;
    if (chosen.currency) p.currency = chosen.currency;
  }
  const availability = str(row.availability)?.toLowerCase().replace(/\s/g, "_");
  if (availability === "in_stock") p.inStock = true;
  else if (availability && ["out_of_stock", "preorder", "backorder"].includes(availability))
    p.inStock = false;
  const condition = str(row.condition)?.toLowerCase();
  if (condition === "new") p.condition = "NEW";
  else if (condition === "refurbished") p.condition = "REFURBISHED";
  else if (condition === "used") p.condition = "USED";

  const gtin = str(row.gtin);
  if (gtin && /^\d+$/.test(gtin.replace(/\s/g, ""))) p.ean = gtin.replace(/\s/g, "");
  const mpn = str(row.mpn);
  if (mpn) p.mpn = mpn;
  const brand = str(row.brand);
  if (brand) p.brand = brand;
  const id = str(row.id);
  if (id) p.sku = id;

  const shipping = Array.isArray(row.shipping)
    ? (row.shipping as { country?: string; price?: string }[])
    : [];
  const be = shipping.filter((s) => s.country?.toUpperCase() === "BE");
  if (be.length > 0) {
    // Several services to BE: the cheapest one is what the buyer can choose.
    const amounts = be
      .map((s) => priceWithCurrency(s.price)?.price)
      .filter((x): x is string => !!x);
    if (amounts.length > 0) {
      p.shippingCost = amounts.sort(
        (a, b) => Number(a.replace(".", "")) - Number(b.replace(".", "")),
      )[0]!;
      p.deliversToBelgium = true;
    }
  }
  const threshold = priceWithCurrency(row.free_shipping_threshold);
  if (threshold) p.freeShippingThreshold = threshold.price;
  return p;
}
