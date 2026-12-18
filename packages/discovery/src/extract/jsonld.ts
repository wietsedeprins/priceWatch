import type { OfferCondition } from "../provider.interface.js";
import { parseCurrency, parsePrice } from "../pricing/price-extractor.js";
import { decodeHtmlEntities } from "../util/text.js";
import type { ExtractedProduct } from "./types.js";

type Node = Record<string, unknown>;

const isObject = (v: unknown): v is Node =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const asArray = <T>(v: T | T[] | undefined | null): T[] =>
  v == null ? [] : Array.isArray(v) ? v : [v];

function typeNames(node: Node): string[] {
  return asArray(node["@type"] as string | string[] | undefined).map((t) =>
    String(t)
      .replace(/^https?:\/\/schema\.org\//, "")
      .replace(/^schema:/, ""),
  );
}

function text(v: unknown): string | undefined {
  if (typeof v === "string") {
    const s = decodeHtmlEntities(v).replace(/\s+/g, " ").trim();
    return s || undefined;
  }
  if (typeof v === "number") return String(v);
  if (isObject(v)) return text(v.name ?? v["@value"]);
  if (Array.isArray(v)) return text(v[0]);
  return undefined;
}

/** All JSON-LD blocks in an HTML document (invalid blocks are skipped). */
export function readJsonLdBlocks(html: string): unknown[] {
  const out: unknown[] = [];
  const re = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  for (const m of html.matchAll(re)) {
    const raw = m[1]!.trim().replace(/^<!\[CDATA\[|\]\]>$/g, "");
    try {
      out.push(JSON.parse(raw));
    } catch {
      // Some sites emit control characters inside strings; try once more without them.
      try {
        // eslint-disable-next-line no-control-regex -- stripping control characters is the point
        out.push(JSON.parse(raw.replace(/[\u0000-\u001f]+/g, " ")));
      } catch {
        /* unusable block */
      }
    }
  }
  return out;
}

/** Product nodes from JSON-LD, including @graph, mainEntity and ProductGroup variants. */
export function findProductNodes(blocks: unknown[]): Node[] {
  const products: Node[] = [];
  const seen = new Set<unknown>();
  const visit = (v: unknown, depth: number) => {
    if (depth > 6 || v == null || seen.has(v)) return;
    if (Array.isArray(v)) return v.forEach((x) => visit(x, depth + 1));
    if (!isObject(v)) return;
    seen.add(v);
    const types = typeNames(v);
    if (types.includes("Product") || types.includes("IndividualProduct")) products.push(v);
    if (types.includes("ProductGroup")) visit(v.hasVariant, depth + 1);
    visit(v["@graph"], depth + 1);
    visit(v.mainEntity, depth + 1);
    visit(v.itemListElement, depth + 1);
    if (typeNames(v).includes("ListItem")) visit(v.item, depth + 1);
  };
  visit(blocks, 0);
  return products;
}

export function mapCondition(v: unknown): OfferCondition | undefined {
  const s = text(v)?.toLowerCase();
  if (!s) return undefined;
  if (s.includes("refurbished")) return "REFURBISHED";
  if (s.includes("used") || s.includes("damaged")) return "USED";
  if (s.includes("new")) return "NEW";
  return undefined;
}

export function mapAvailability(v: unknown): boolean | undefined {
  const s = text(v)
    ?.toLowerCase()
    .replace(/^https?:\/\/schema\.org\//, "")
    .replace(/[\s_-]/g, "");
  if (!s) return undefined;
  if (["instock", "limitedavailability", "onlineonly"].includes(s)) return true;
  // Out of stock, pre/back orders and in-store-only offers cannot be delivered now.
  if (
    [
      "outofstock",
      "soldout",
      "discontinued",
      "preorder",
      "presale",
      "backorder",
      "instoreonly",
    ].includes(s)
  )
    return false;
  return undefined;
}

interface OfferData {
  price?: string;
  currency?: string;
  inStock?: boolean;
  condition?: OfferCondition;
  priceIncludesVat?: boolean;
  seller?: string;
  url?: string;
  shippingCost?: string;
  freeShippingThreshold?: string;
  deliversToBelgium?: boolean;
}

function readPrice(offer: Node): { price?: string; currency?: string; vat?: boolean } {
  const specs = asArray(offer.priceSpecification as unknown).filter(isObject);
  // Prefer the actual sale price; skip strikethrough/list prices.
  const sale = specs.find((s) => !/strikethrough|listprice|msrp/i.test(text(s.priceType) ?? ""));
  const price = parsePrice(offer.price ?? sale?.price) ?? undefined;
  const currency = parseCurrency(offer.priceCurrency ?? sale?.priceCurrency);
  const vatRaw = sale?.valueAddedTaxIncluded ?? offer.valueAddedTaxIncluded;
  const vat =
    vatRaw === true || vatRaw === "true"
      ? true
      : vatRaw === false || vatRaw === "false"
        ? false
        : undefined;
  const out: { price?: string; currency?: string; vat?: boolean } = {};
  if (price) out.price = price;
  if (currency) out.currency = currency;
  if (vat !== undefined) out.vat = vat;
  return out;
}

function destinationCountries(detail: Node): string[] {
  return asArray(detail.shippingDestination as unknown)
    .filter(isObject)
    .flatMap((d) => asArray(d.addressCountry as unknown))
    .map((c) => (isObject(c) ? text(c.name ?? c.identifier) : text(c)))
    .filter((c): c is string => !!c)
    .map((c) => c.toUpperCase());
}

/** Shipping to Belgium from OfferShippingDetails; only explicit BE statements are used. */
function readShippingToBelgium(
  offer: Node,
): Pick<OfferData, "shippingCost" | "freeShippingThreshold" | "deliversToBelgium"> {
  const details = asArray(offer.shippingDetails as unknown).filter(isObject);
  for (const d of details) {
    const countries = destinationCountries(d);
    if (
      !countries.includes("BE") &&
      !countries.includes("BELGIUM") &&
      !countries.includes("BELGIË")
    )
      continue;
    if (d.doesNotShip === true || d.doesNotShip === "true") return { deliversToBelgium: false };
    const out: Pick<OfferData, "shippingCost" | "freeShippingThreshold" | "deliversToBelgium"> = {
      deliversToBelgium: true,
    };
    const rate = asArray(d.shippingRate as unknown).find(isObject);
    if (rate) {
      const cur = parseCurrency(rate.currency);
      const value = parsePrice(rate.value ?? rate.price);
      if (value && (!cur || cur === "EUR")) out.shippingCost = value;
    }
    const threshold = d.freeShippingThreshold;
    if (isObject(threshold)) {
      const v = parsePrice(threshold.value ?? threshold.price);
      if (v) out.freeShippingThreshold = v;
    }
    return out;
  }
  return {};
}

function readOffers(product: Node): OfferData[] {
  const out: OfferData[] = [];
  for (const raw of asArray(product.offers as unknown).filter(isObject)) {
    if (typeNames(raw).includes("AggregateOffer")) {
      const nested = asArray(raw.offers as unknown).filter(isObject);
      if (nested.length > 0) {
        out.push(...readOffers({ offers: nested }));
        continue;
      }
      // Only usable when it describes exactly one price.
      const low = parsePrice(raw.lowPrice);
      const high = parsePrice(raw.highPrice);
      const count = Number(raw.offerCount ?? 0);
      if (low && (low === high || count === 1)) {
        const o: OfferData = { price: low };
        const currency = parseCurrency(raw.priceCurrency);
        if (currency) o.currency = currency;
        out.push(o);
      }
      continue;
    }
    const { price, currency, vat } = readPrice(raw);
    const o: OfferData = { ...readShippingToBelgium(raw) };
    if (price) o.price = price;
    if (currency) o.currency = currency;
    if (vat !== undefined) o.priceIncludesVat = vat;
    const inStock = mapAvailability(raw.availability);
    if (inStock !== undefined) o.inStock = inStock;
    const condition = mapCondition(raw.itemCondition);
    if (condition) o.condition = condition;
    const seller = isObject(raw.seller) ? text(raw.seller.name) : undefined;
    if (seller) o.seller = seller;
    const url = text(raw.url);
    if (url) o.url = url;
    out.push(o);
  }
  return out;
}

function firstIdentifier(node: Node, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = text(node[k]);
    if (v) return v.replace(/\s/g, "");
  }
  return undefined;
}

/** Pick the offer to report: per condition the lowest in-stock price (then lowest overall). */
function pickOffer(offers: OfferData[]): OfferData | undefined {
  const priced = offers.filter((o) => o.price && (o.currency ?? "EUR") === "EUR");
  if (priced.length === 0) return offers[0];
  const cents = (o: OfferData) => Number(o.price!.replace(".", ""));
  const sorted = [...priced].sort((a, b) => cents(a) - cents(b));
  return sorted.find((o) => o.inStock === true) ?? sorted[0];
}

/** Extract product offers from schema.org JSON-LD on a page. */
export function extractJsonLdProducts(html: string): ExtractedProduct[] {
  const results: ExtractedProduct[] = [];
  for (const node of findProductNodes(readJsonLdBlocks(html))) {
    const title = text(node.name);
    if (!title) continue;
    const offers = readOffers(node);
    const byCondition = new Map<string, OfferData[]>();
    for (const o of offers.length > 0 ? offers : [{}]) {
      const key = o.condition ?? "";
      byCondition.set(key, [...(byCondition.get(key) ?? []), o]);
    }
    for (const group of byCondition.values()) {
      const offer = pickOffer(group) ?? {};
      const p: ExtractedProduct = { title };
      const brand = text(node.brand);
      if (brand) p.brand = brand;
      const ean = firstIdentifier(node, ["gtin13", "gtin", "gtin14", "gtin12", "gtin8", "ean"]);
      if (ean && /^\d+$/.test(ean)) p.ean = ean;
      const mpn = firstIdentifier(node, ["mpn"]);
      if (mpn) p.mpn = mpn;
      const model = text(node.model);
      if (model) p.model = model;
      const sku = firstIdentifier(node, ["sku", "productID"]);
      if (sku) p.sku = sku;
      const condition = offer.condition ?? mapCondition(node.itemCondition);
      if (condition) p.condition = condition;
      if (offer.price) p.productPrice = offer.price;
      if (offer.currency) p.currency = offer.currency;
      if (offer.inStock !== undefined) p.inStock = offer.inStock;
      if (offer.priceIncludesVat !== undefined) p.priceIncludesVat = offer.priceIncludesVat;
      if (offer.seller) p.retailerName = offer.seller;
      if (offer.url) p.url = offer.url;
      if (offer.shippingCost) p.shippingCost = offer.shippingCost;
      if (offer.freeShippingThreshold) p.freeShippingThreshold = offer.freeShippingThreshold;
      if (offer.deliversToBelgium !== undefined) p.deliversToBelgium = offer.deliversToBelgium;
      results.push(p);
    }
  }
  return results;
}

function metaContent(html: string, key: string): string | undefined {
  const esc = key.replace(/[.*+?^${}()|[\]\\:]/g, "\\$&");
  const a = new RegExp(
    `<meta[^>]+(?:property|name|itemprop)=["']${esc}["'][^>]*content=["']([^"']*)["']`,
    "i",
  );
  const b = new RegExp(
    `<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name|itemprop)=["']${esc}["']`,
    "i",
  );
  const m = html.match(a) ?? html.match(b);
  return m ? decodeHtmlEntities(m[1]!).trim() || undefined : undefined;
}

/** Fallback: Open Graph / product meta tags (og:title + product:price:amount). */
export function extractMetaProduct(html: string): ExtractedProduct | null {
  const amount = metaContent(html, "product:price:amount") ?? metaContent(html, "og:price:amount");
  const title = metaContent(html, "og:title");
  if (!amount || !title) return null;
  const price = parsePrice(amount);
  if (!price) return null;
  const p: ExtractedProduct = { title, productPrice: price };
  const currency = parseCurrency(
    metaContent(html, "product:price:currency") ?? metaContent(html, "og:price:currency"),
  );
  if (currency) p.currency = currency;
  const availability = mapAvailability(
    metaContent(html, "product:availability") ?? metaContent(html, "og:availability"),
  );
  if (availability !== undefined) p.inStock = availability;
  const condition = mapCondition(metaContent(html, "product:condition"));
  if (condition) p.condition = condition;
  const brand = metaContent(html, "product:brand");
  if (brand) p.brand = brand;
  const ean = metaContent(html, "product:ean") ?? metaContent(html, "product:upc");
  if (ean && /^\d+$/.test(ean)) p.ean = ean;
  const site = metaContent(html, "og:site_name");
  if (site) p.retailerName = site;
  return p;
}

/** All products on a page: JSON-LD first, meta tags as a fallback. */
export function extractProductsFromHtml(html: string): ExtractedProduct[] {
  const fromJsonLd = extractJsonLdProducts(html);
  if (fromJsonLd.length > 0) {
    const site = metaContent(html, "og:site_name");
    return site
      ? fromJsonLd.map((p) => (p.retailerName ? p : { ...p, retailerName: site }))
      : fromJsonLd;
  }
  const meta = extractMetaProduct(html);
  return meta ? [meta] : [];
}
