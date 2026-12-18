import type { Prisma, PrismaClient } from "@pricewatch/database";
import {
  DEFAULT_PRODUCT_LIMIT,
  NotFoundError,
  addMoney,
  centsToMoney,
  moneyToCents,
  runHealthChecks,
  type HealthCheck,
} from "@pricewatch/shared";
import { decimalToString, iso } from "../lib/serialize.js";
import { priceStats } from "./checks.js";

type Country = "BE" | "NL" | "DE" | "FR";
const FINISHED: Prisma.PriceCheckWhereInput["status"] = { in: ["COMPLETED", "PARTIAL"] };
const DAY_MS = 86_400_000;

async function userTimeZone(prisma: PrismaClient, userId: string): Promise<string> {
  const s = await prisma.userSettings.findUnique({ where: { userId }, select: { timezone: true } });
  return s?.timezone ?? "Europe/Brussels";
}

// ---------------------------------------------------------------- price series (charts)

export interface PricePoint {
  date: string;
  country: Country;
  bestTotalPrice: string;
}

/**
 * Lowest alert-eligible total price per local calendar day and country (chart data).
 * Only verified offers with known shipping count, in the product's countries and condition.
 */
export async function priceSeries(
  prisma: PrismaClient,
  userId: string,
  id: string,
  q: { days: number; country?: Country },
  now = new Date(),
) {
  const tracked = await prisma.trackedProduct.findFirst({
    where: { id, userId },
    select: {
      id: true,
      productId: true,
      countries: true,
      product: { select: { condition: true } },
    },
  });
  if (!tracked) throw new NotFoundError("Product niet gevonden");
  const countries = q.country
    ? tracked.countries.filter((c) => c === q.country)
    : tracked.countries;
  const tz = await userTimeZone(prisma, userId);
  const since = new Date(now.getTime() - q.days * DAY_MS);
  const rows =
    countries.length === 0
      ? []
      : await prisma.$queryRaw<{ day: string; country: Country; best: string }[]>`
          SELECT to_char(o."observedAt" AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day,
                 po."country"::text AS country,
                 MIN(o."totalPrice")::text AS best
          FROM "price_observations" o
          JOIN "product_offers" po ON po."id" = o."offerId"
          WHERE po."productId" = ${tracked.productId}::uuid
            AND o."alertEligible" = true
            AND o."observedAt" >= ${since}
            AND po."condition"::text = ${tracked.product.condition}
            AND po."country"::text = ANY(${countries as string[]})
          GROUP BY 1, 2
          ORDER BY 1, 2`;
  const points: PricePoint[] = rows.map((r) => ({
    date: r.day,
    country: r.country,
    bestTotalPrice: centsToMoney(moneyToCents(r.best)),
  }));
  return { productId: tracked.id, days: q.days, timezone: tz, countries, points };
}

// ---------------------------------------------------------------- savings report

/** a - b as a signed money string ("-6.00" when below). */
const subtract = (a: string, b: string): string => {
  const diff = moneyToCents(a) - moneyToCents(b);
  return diff < 0n ? `-${centsToMoney(-diff)}` : centsToMoney(diff);
};

/** Savings = highest best price in the period minus the current best price (never negative). */
export async function savingsReport(
  prisma: PrismaClient,
  userId: string,
  q: { days: number },
  now = new Date(),
) {
  const since = new Date(now.getTime() - q.days * DAY_MS);
  const tracked = await prisma.trackedProduct.findMany({
    where: { userId, active: true },
    select: {
      id: true,
      product: { select: { name: true } },
      priceRules: {
        where: { enabled: true, type: { in: ["BELOW_THRESHOLD", "EQUALS_THRESHOLD"] } },
        select: { thresholdPrice: true },
      },
    },
    orderBy: [{ addedAt: "asc" }, { id: "asc" }],
  });
  const ids = tracked.map((t) => t.id);
  const highs = ids.length
    ? await prisma.priceCheck.groupBy({
        by: ["trackedProductId"],
        where: { trackedProductId: { in: ids }, status: FINISHED, finishedAt: { gte: since } },
        _max: { bestTotalPrice: true },
      })
    : [];
  const highById = new Map(highs.map((h) => [h.trackedProductId, h._max.bestTotalPrice]));

  let totalSavings = "0.00";
  let belowThreshold = 0;
  const products = [];
  for (const t of tracked) {
    const stats = await priceStats(prisma, t.id);
    const current = stats?.bestTotalPrice ?? null;
    const highest = decimalToString(highById.get(t.id) ?? null);
    const thresholds = t.priceRules
      .map((r) => decimalToString(r.thresholdPrice))
      .filter((v): v is string => v !== null)
      .sort((a, b) => (moneyToCents(a) < moneyToCents(b) ? -1 : 1));
    const threshold = thresholds.at(-1) ?? null;
    let savings: string | null = null;
    let savingsPercent: string | null = null;
    if (current && highest && moneyToCents(highest) > 0n) {
      const diff = moneyToCents(highest) - moneyToCents(current);
      savings = centsToMoney(diff > 0n ? diff : 0n);
      // Percentage with two decimals, exact (rounded half up).
      const bp =
        ((diff > 0n ? diff : 0n) * 10_000n * 2n + moneyToCents(highest)) /
        (2n * moneyToCents(highest));
      savingsPercent = centsToMoney(bp);
      totalSavings = addMoney(totalSavings, savings);
    }
    const isBelow =
      current !== null && threshold !== null && moneyToCents(current) <= moneyToCents(threshold);
    if (isBelow) belowThreshold += 1;
    products.push({
      productId: t.id,
      name: t.product.name,
      currentBestPrice: current,
      highestBestPrice: highest,
      lowestEver: stats?.lowestEver ?? null,
      changePercent: stats?.changePercent ?? null,
      thresholdPrice: threshold,
      distanceToThreshold: current && threshold ? subtract(current, threshold) : null,
      belowThreshold: isBelow,
      savings,
      savingsPercent,
      lastCheckedAt: stats?.lastCheckedAt ?? null,
      lastCheckStatus: stats?.lastCheckStatus ?? null,
    });
  }
  return {
    days: q.days,
    from: since.toISOString(),
    to: now.toISOString(),
    totals: { products: products.length, belowThreshold, savings: totalSavings },
    products,
  };
}

// ---------------------------------------------------------------- search sources and status

/** Configured discovery sources (global) with this user's run statistics. Never exposes config. */
export async function listSearchSources(
  prisma: PrismaClient,
  userId: string,
  q: { days: number },
  now = new Date(),
) {
  const since = new Date(now.getTime() - q.days * DAY_MS);
  const [sources, stats, last] = await Promise.all([
    prisma.searchSource.findMany({ orderBy: [{ priority: "asc" }, { name: "asc" }] }),
    prisma.searchRun.groupBy({
      by: ["sourceId", "status"],
      where: { trackedProduct: { userId }, createdAt: { gte: since } },
      _count: { _all: true },
      _sum: { resultsAccepted: true },
    }),
    prisma.searchRun.groupBy({
      by: ["sourceId"],
      where: { trackedProduct: { userId } },
      _max: { finishedAt: true },
    }),
  ]);
  const lastById = new Map(last.map((l) => [l.sourceId, l._max.finishedAt]));
  return sources.map((s) => {
    const mine = stats.filter((r) => r.sourceId === s.id);
    const count = (status: string) =>
      mine.filter((r) => r.status === status).reduce((n, r) => n + r._count._all, 0);
    return {
      id: s.id,
      name: s.name,
      type: s.type,
      country: s.country,
      priority: s.priority,
      enabled: s.enabled,
      runs: mine.reduce((n, r) => n + r._count._all, 0),
      completed: count("COMPLETED"),
      partial: count("PARTIAL"),
      failed: count("FAILED"),
      resultsAccepted: mine.reduce((n, r) => n + (r._sum.resultsAccepted ?? 0), 0),
      lastRunAt: iso(lastById.get(s.id) ?? null),
    };
  });
}

export async function setSearchSourceEnabled(prisma: PrismaClient, id: string, enabled: boolean) {
  const source = await prisma.searchSource.findUnique({ where: { id } });
  if (!source) throw new NotFoundError("Zoekbron niet gevonden");
  return prisma.searchSource.update({ where: { id }, data: { enabled } });
}

/** Recent searches (discovery runs) and running checks of this user, optionally per product. */
export async function searchStatus(
  prisma: PrismaClient,
  userId: string,
  q: { productId?: string; limit: number },
) {
  if (q.productId) {
    const owned = await prisma.trackedProduct.findFirst({
      where: { id: q.productId, userId },
      select: { id: true },
    });
    if (!owned) throw new NotFoundError("Product niet gevonden");
  }
  const productFilter = q.productId ? { id: q.productId } : {};
  const [runs, running, lastCheck] = await Promise.all([
    prisma.searchRun.findMany({
      where: { trackedProduct: { userId, ...productFilter } },
      include: {
        source: { select: { name: true, type: true } },
        trackedProduct: { select: { id: true, product: { select: { name: true } } } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      take: q.limit,
    }),
    prisma.priceCheck.findMany({
      where: {
        status: { in: ["PENDING", "RUNNING"] },
        trackedProduct: { userId, ...productFilter },
      },
      select: { id: true, trackedProductId: true, trigger: true, startedAt: true },
      orderBy: { startedAt: "desc" },
    }),
    prisma.priceCheck.findFirst({
      where: { trackedProduct: { userId, ...productFilter } },
      orderBy: [{ startedAt: "desc" }, { id: "asc" }],
      select: { status: true, startedAt: true, finishedAt: true, errorMessage: true },
    }),
  ]);
  return {
    runningChecks: running.map((c) => ({
      id: c.id,
      productId: c.trackedProductId,
      trigger: c.trigger,
      startedAt: iso(c.startedAt),
    })),
    lastCheck: lastCheck
      ? {
          status: lastCheck.status,
          startedAt: iso(lastCheck.startedAt),
          finishedAt: iso(lastCheck.finishedAt),
          errorMessage: lastCheck.errorMessage,
        }
      : null,
    recentSearches: runs.map((r) => ({
      id: r.id,
      productId: r.trackedProduct.id,
      productName: r.trackedProduct.product.name,
      source: r.source?.name ?? null,
      sourceType: r.source?.type ?? null,
      country: r.country,
      status: r.status,
      resultsFound: r.resultsFound,
      resultsAccepted: r.resultsAccepted,
      errorMessage: r.errorMessage,
      startedAt: iso(r.startedAt),
      finishedAt: iso(r.finishedAt),
    })),
  };
}

// ---------------------------------------------------------------- system status

export type QueueStats = () => Promise<Record<string, number>>;

export async function systemStatus(
  prisma: PrismaClient,
  userId: string,
  deps: { checks: Record<string, HealthCheck>; version: string; queueStats?: QueueStats },
  now = new Date(),
) {
  const since = new Date(now.getTime() - DAY_MS);
  const [health, queue, settings, activeProducts, checks, lastDaily, outboxPending, deliveries] =
    await Promise.all([
      runHealthChecks("api", deps.checks),
      deps.queueStats ? deps.queueStats().catch(() => null) : Promise.resolve(null),
      prisma.userSettings.findUnique({ where: { userId } }),
      prisma.trackedProduct.count({ where: { userId, active: true } }),
      prisma.priceCheck.groupBy({
        by: ["status"],
        where: { trackedProduct: { userId }, startedAt: { gte: since } },
        _count: { _all: true },
      }),
      prisma.priceCheck.findFirst({
        where: { trackedProduct: { userId }, trigger: "DAILY" },
        orderBy: [{ startedAt: "desc" }, { id: "asc" }],
        select: { startedAt: true },
      }),
      // System-wide backlog (a count only, no personal data).
      prisma.outboxEvent.count({ where: { processedAt: null } }),
      prisma.notificationLog.groupBy({
        by: ["status"],
        where: { channel: { userId }, createdAt: { gte: since } },
        _count: { _all: true },
      }),
    ]);
  const byStatus = (rows: { status: string; _count: { _all: number } }[]) =>
    Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
  return {
    status: health.status,
    version: deps.version,
    timestamp: now.toISOString(),
    services: health.checks,
    queue,
    schedule: {
      dailyCheckTime: settings?.dailyCheckTime ?? "07:00",
      timezone: settings?.timezone ?? "Europe/Brussels",
      lastDailyCheckAt: iso(lastDaily?.startedAt ?? null),
    },
    products: { active: activeProducts, limit: settings?.productLimit ?? DEFAULT_PRODUCT_LIMIT },
    checksLast24h: byStatus(checks),
    notificationsLast24h: byStatus(deliveries),
    outboxBacklog: outboxPending,
  };
}
