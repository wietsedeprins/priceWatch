import type {
  DiscoveryReport,
  EvaluatedOffer,
  ProviderRun,
  RetailerIdentity,
} from "@pricewatch/discovery";
import { Prisma, type PrismaClient } from "@pricewatch/database";
import { assessAlertEligibility } from "@pricewatch/price-engine";

type Tx = Prisma.TransactionClient;

export interface PersistSummary {
  runsCreated: number;
  runsSkipped: number;
  offersUpserted: number;
  observationsCreated: number;
}

const RUN_STATUS = { COMPLETED: "COMPLETED", PARTIAL: "PARTIAL", FAILED: "FAILED" } as const;

/** Provenance stored with every search result (shown in the dashboard, used for audits). */
function extractedData(r: EvaluatedOffer): Prisma.InputJsonValue {
  const o = r.offer;
  return {
    provider: o.provider,
    sourceType: o.sourceType,
    sourceUrl: o.sourceUrl,
    extractedAt: o.extractedAt,
    country: o.country,
    retailer: r.retailer ? { domain: r.retailer.domain, name: r.retailer.name } : null,
    identifiers: {
      ean: o.ean ?? null,
      mpn: o.mpn ?? null,
      model: o.model ?? null,
      sku: o.sku ?? null,
    },
    currency: o.currency,
    productPrice: o.productPrice ?? null,
    shippingCost: r.price ? r.price.shippingCost : (o.shippingCost ?? null),
    shippingKnown: r.price?.complete ?? false,
    extraCosts: r.price?.extraCosts ?? o.extraCosts ?? null,
    totalPrice: r.price?.totalPrice ?? null,
    inStock: o.inStock ?? null,
    condition: o.condition ?? null,
    priceIncludesVat: o.priceIncludesVat ?? null,
    deliversToBelgium: o.deliversToBelgium ?? null,
    matchBasis: r.match?.basis ?? null,
    conflicts: r.match?.conflicts ?? [],
    verified: r.verified,
    notes: r.notes,
  };
}

/** Find or create the retailer for a registrable domain (race-safe via the unique domain). */
async function ensureRetailer(prisma: PrismaClient, identity: RetailerIdentity): Promise<string> {
  const existing = await prisma.retailerDomain.findUnique({ where: { domain: identity.domain } });
  if (existing) return existing.retailerId;
  try {
    const retailer = await prisma.retailer.create({
      data: {
        name: identity.name,
        country: identity.country,
        baseUrl: identity.baseUrl,
        domains: { create: { domain: identity.domain, country: identity.country } },
      },
    });
    return retailer.id;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const again = await prisma.retailerDomain.findUniqueOrThrow({
        where: { domain: identity.domain },
      });
      return again.retailerId;
    }
    throw err;
  }
}

async function ensureSource(prisma: PrismaClient, run: ProviderRun): Promise<string> {
  const existing = await prisma.searchSource.findUnique({
    where: { name: run.provider },
    select: { id: true },
  });
  if (existing) return existing.id;
  try {
    return (
      await prisma.searchSource.create({ data: { name: run.provider, type: run.sourceType } })
    ).id;
  } catch (err) {
    // Created concurrently by another job.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return (await prisma.searchSource.findUniqueOrThrow({ where: { name: run.provider } })).id;
    }
    throw err;
  }
}

/**
 * Store a discovery report: one search run per provider and country (with every result
 * and its provenance), and for accepted offers the retailer, the offer and one price
 * observation. Idempotent per `jobKey`: a retried job does not store anything twice.
 */
export async function persistDiscoveryReport(
  prisma: PrismaClient,
  params: {
    trackedProductId: string;
    productId: string;
    jobKey: string;
    report: DiscoveryReport;
    /** The price check (Sprint 3) the search runs belong to. */
    priceCheckId?: string;
    now?: Date;
  },
): Promise<PersistSummary> {
  const { report, trackedProductId, productId, jobKey } = params;
  const priceCheckId = params.priceCheckId ?? null;
  const now = params.now ?? new Date();
  const winners = new Set(report.offers);
  const summary: PersistSummary = {
    runsCreated: 0,
    runsSkipped: 0,
    offersUpserted: 0,
    observationsCreated: 0,
  };

  for (const run of report.runs) {
    const runKey = `${jobKey}:${run.country}:${run.provider}`;
    if (await prisma.searchRun.findUnique({ where: { runKey }, select: { id: true } })) {
      summary.runsSkipped++;
      continue;
    }
    const sourceId = await ensureSource(prisma, run);
    // Retailers are created outside the run transaction (shared, race-safe).
    const retailerIds = new Map<string, string>();
    for (const r of run.results) {
      if (winners.has(r) && r.retailer && !retailerIds.has(r.retailer.domain)) {
        retailerIds.set(r.retailer.domain, await ensureRetailer(prisma, r.retailer));
      }
    }

    const errorParts = [run.error, ...run.warnings.slice(0, 10)].filter(Boolean);
    try {
      await prisma.$transaction(async (tx: Tx) => {
        const searchRun = await tx.searchRun.create({
          data: {
            trackedProductId,
            sourceId,
            runKey,
            priceCheckId,
            status: RUN_STATUS[run.status],
            query: run.queries.join(" | ").slice(0, 1000),
            country: run.country,
            resultsFound: run.results.length,
            resultsAccepted: run.results.filter((r) => r.accepted).length,
            errorMessage: errorParts.length > 0 ? errorParts.join("\n").slice(0, 2000) : null,
            startedAt: new Date(run.startedAt),
            finishedAt: new Date(run.finishedAt),
          },
        });
        if (run.results.length > 0) {
          await tx.searchResult.createMany({
            data: run.results.map((r) => ({
              searchRunId: searchRun.id,
              productUrl: r.url.slice(0, 2000),
              title: r.offer.title.slice(0, 500),
              extractedData: extractedData(r),
              matchScore: r.match ? new Prisma.Decimal(r.match.score) : null,
              accepted: r.accepted,
              rejectionReason: r.rejectionReason ?? null,
            })),
          });
        }
        for (const r of run.results) {
          if (!winners.has(r) || !r.price || !r.retailer) continue;
          const retailerId = retailerIds.get(r.retailer.domain)!;
          const fields = {
            title: r.offer.title.slice(0, 500),
            gtin: r.offer.ean ?? null,
            retailerSku: r.offer.sku ?? null,
            productPrice: r.price.productPrice,
            shippingCost: r.price.shippingCost,
            extraCosts: r.price.extraCosts,
            totalPrice: r.price.totalPrice,
            currency: r.offer.currency,
            country: r.offer.country,
            condition: r.offer.condition ?? "NEW",
            inStock: r.offer.inStock ?? null,
            matchScore: r.match ? new Prisma.Decimal(r.match.score) : null,
            verifiedAt: r.verified ? now : null,
            lastCheckedAt: now,
            active: true,
            extractionMethod: r.offer.sourceType,
          };
          const offer = await tx.productOffer.upsert({
            where: {
              productId_retailerId_productUrl: { productId, retailerId, productUrl: r.url },
            },
            create: { productId, retailerId, productUrl: r.url, ...fields },
            update: fields,
          });
          const eligibility = assessAlertEligibility({
            verified: r.verified,
            shippingKnown: r.price.complete,
            currency: r.offer.currency,
            inStock: r.offer.inStock ?? null,
            priceIncludesVat: r.offer.priceIncludesVat ?? null,
            deliversToBelgium: r.offer.deliversToBelgium ?? null,
          });
          await tx.priceObservation.create({
            data: {
              offerId: offer.id,
              searchRunId: searchRun.id,
              productPrice: r.price.productPrice,
              shippingCost: r.price.shippingCost,
              extraCosts: r.price.extraCosts,
              totalPrice: r.price.totalPrice,
              currency: r.offer.currency,
              inStock: r.offer.inStock ?? null,
              sourceUrl: r.offer.sourceUrl.slice(0, 2000),
              extractionMethod: r.offer.sourceType,
              observedAt: new Date(r.offer.extractedAt),
              alertEligible: eligibility.eligible,
            },
          });
          summary.offersUpserted++;
          summary.observationsCreated++;
        }
      });
      summary.runsCreated++;
    } catch (err) {
      // A concurrent attempt of the same job stored this run first: nothing to do.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002" &&
        String(err.meta?.target ?? err.message).includes("runKey")
      ) {
        summary.runsSkipped++;
        continue;
      }
      throw err;
    }
  }
  return summary;
}
