import {
  feedConfigSchema,
  type DiscoveryReport,
  type DiscoveryRequest,
  type DiscoveryService,
  type FeedConfig,
  type ProductTarget,
  type SearchCountry,
  type ShippingProfile,
} from "@pricewatch/discovery";
import type { PrismaClient } from "@pricewatch/database";
import type { Logger } from "@pricewatch/shared";
import { z } from "zod";
import { persistDiscoveryReport, type PersistSummary } from "./persist.js";

/** `system_settings` key holding configured shipping conditions to Belgium per retailer domain. */
export const SHIPPING_PROFILES_KEY = "discovery.shippingProfiles";

const money = z.string().regex(/^\d{1,10}(\.\d{1,2})?$/);
const shippingProfilesSchema = z.record(
  z.string().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/),
  z.object({ cost: money, freeFrom: money.optional() }),
);

/** Enabled product feeds from `search_sources`; invalid configurations are skipped with a warning. */
export async function loadFeedSources(
  prisma: PrismaClient,
  logger: Logger,
): Promise<{ name: string; config: FeedConfig }[]> {
  const rows = await prisma.searchSource.findMany({
    where: { type: "PRODUCT_FEED", enabled: true },
    orderBy: { priority: "asc" },
  });
  return rows.flatMap((row) => {
    const parsed = feedConfigSchema.safeParse(row.config);
    if (!parsed.success) {
      logger.warn({ source: row.name }, "Invalid feed configuration skipped");
      return [];
    }
    return [{ name: row.name, config: parsed.data }];
  });
}

export async function loadShippingProfiles(
  prisma: PrismaClient,
  logger: Logger,
): Promise<Record<string, ShippingProfile>> {
  const row = await prisma.systemSetting.findUnique({ where: { key: SHIPPING_PROFILES_KEY } });
  if (!row) return {};
  const parsed = shippingProfilesSchema.safeParse(row.value);
  if (!parsed.success) {
    logger.warn({ key: SHIPPING_PROFILES_KEY }, "Invalid shipping profiles ignored");
    return {};
  }
  const out: Record<string, ShippingProfile> = {};
  for (const [domain, p] of Object.entries(parsed.data)) {
    out[domain] = p.freeFrom ? { cost: p.cost, freeFrom: p.freeFrom } : { cost: p.cost };
  }
  return out;
}

export interface DiscoveryJobResult {
  trackedProductId: string;
  status: DiscoveryReport["status"];
  offersAccepted: number;
  offersVerified: number;
  persisted: PersistSummary;
}

/**
 * The discovery request for a tracked product: its catalogue identity, countries and the
 * known offer URLs to re-check. Null when the tracked product is missing or inactive.
 */
export async function loadDiscoveryRequest(
  prisma: PrismaClient,
  trackedProductId: string,
): Promise<{ productId: string; request: DiscoveryRequest } | null> {
  const tracked = await prisma.trackedProduct.findUnique({
    where: { id: trackedProductId },
    include: { product: { include: { identifiers: true } } },
  });
  if (!tracked || !tracked.active) return null;

  const { product } = tracked;
  const ean = product.identifiers.find(
    (i) => i.type === "EAN" || i.type === "GTIN" || i.type === "UPC",
  )?.value;
  const mpn = product.identifiers.find((i) => i.type === "MPN")?.value;
  const target: ProductTarget = { name: product.name, condition: product.condition };
  if (product.brand) target.brand = product.brand;
  if (product.model) target.model = product.model;
  if (ean) target.ean = ean;
  if (mpn) target.mpn = mpn;

  const countries = tracked.countries as SearchCountry[];
  const known = await prisma.productOffer.findMany({
    where: { productId: product.id, active: true, country: { in: countries } },
    select: { productUrl: true, country: true },
    orderBy: { lastCheckedAt: "desc" },
    take: 100,
  });
  const knownUrls: Partial<Record<SearchCountry, string[]>> = {};
  for (const o of known) (knownUrls[o.country as SearchCountry] ??= []).push(o.productUrl);
  return { productId: product.id, request: { target, countries, knownUrls } };
}

/**
 * Discover and store offers for one tracked product in its countries. Known offer URLs
 * of the product are re-checked as well. Missing or inactive tracked products are skipped.
 */
export async function runDiscoveryForTrackedProduct(deps: {
  prisma: PrismaClient;
  discovery: DiscoveryService;
  logger: Logger;
  trackedProductId: string;
  jobKey: string;
  priceCheckId?: string;
  signal?: AbortSignal;
}): Promise<DiscoveryJobResult | null> {
  const { prisma, logger, trackedProductId } = deps;
  const loaded = await loadDiscoveryRequest(prisma, trackedProductId);
  if (!loaded) {
    logger.info({ trackedProductId }, "Tracked product missing or inactive; discovery skipped");
    return null;
  }
  const report = await deps.discovery.discover({
    ...loaded.request,
    ...(deps.signal ? { signal: deps.signal } : {}),
  });
  const persisted = await persistDiscoveryReport(prisma, {
    trackedProductId,
    productId: loaded.productId,
    jobKey: deps.jobKey,
    report,
    ...(deps.priceCheckId ? { priceCheckId: deps.priceCheckId } : {}),
  });
  const result: DiscoveryJobResult = {
    trackedProductId,
    status: report.status,
    offersAccepted: report.offers.length,
    offersVerified: report.offers.filter((o) => o.verified).length,
    persisted,
  };
  logger.info({ ...result, countries: loaded.request.countries }, "Discovery finished");
  return result;
}
