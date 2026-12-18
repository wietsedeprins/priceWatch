import type { Prisma, PrismaClient } from "@pricewatch/database";
import {
  evaluatePriceRules,
  type AlertCandidate,
  type Observation,
  type PriceStats,
  type RuleConfig,
} from "@pricewatch/price-engine";
import { OUTBOX_EVENTS, type Logger } from "@pricewatch/shared";

type Tx = Prisma.TransactionClient;

/** Outbox event type consumed by the notification worker. */
export const ALERT_CREATED_EVENT = OUTBOX_EVENTS.alertCreated;

export type CheckOutcome = "COMPLETED" | "PARTIAL" | "FAILED";

export interface EvaluationSummary {
  checkId: string;
  /** False when the check was already finished (duplicate execution): nothing was changed. */
  evaluated: boolean;
  alertsCreated: number;
  alertsDeduplicated: number;
  stats: PriceStats | null;
}

const FINISHED = ["COMPLETED", "PARTIAL", "FAILED"] as const;
const money = (d: Prisma.Decimal) => d.toFixed(2);

/**
 * Finish a price check: compare the observations it stored with the product's history,
 * evaluate the enabled alert rules and create alerts, alert events and outbox events in
 * one transaction together with the check result.
 *
 * Safe against duplicate execution and retries:
 * - a per-product advisory lock serialises concurrent evaluations of the same product;
 * - a finished check is never evaluated twice;
 * - alerts are keyed on a deterministic dedupe key (unique in the database), so the same
 *   user, product, offer, rule and price level never alerts twice, across checks too.
 */
export async function evaluatePriceCheck(
  prisma: PrismaClient,
  logger: Logger,
  params: { checkId: string; outcome: CheckOutcome; errorMessage?: string | null; now?: Date },
): Promise<EvaluationSummary> {
  const now = params.now ?? new Date();
  return prisma.$transaction(
    async (tx: Tx) => {
      const check = await tx.priceCheck.findUniqueOrThrow({ where: { id: params.checkId } });
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`price-check:${check.trackedProductId}`}, 0))`;
      // Re-read under the lock: a concurrent attempt may have finished it meanwhile.
      const locked = await tx.priceCheck.findUniqueOrThrow({ where: { id: params.checkId } });
      if ((FINISHED as readonly string[]).includes(locked.status)) {
        return {
          checkId: locked.id,
          evaluated: false,
          alertsCreated: 0,
          alertsDeduplicated: 0,
          stats: null,
        };
      }

      if (params.outcome === "FAILED") {
        await tx.priceCheck.update({
          where: { id: locked.id },
          data: {
            status: "FAILED",
            finishedAt: now,
            errorMessage: params.errorMessage?.slice(0, 2000) ?? "Geen enkele bron gaf resultaat",
          },
        });
        return {
          checkId: locked.id,
          evaluated: true,
          alertsCreated: 0,
          alertsDeduplicated: 0,
          stats: null,
        };
      }

      const tracked = await tx.trackedProduct.findUniqueOrThrow({
        where: { id: locked.trackedProductId },
        include: {
          product: { select: { condition: true } },
          priceRules: { where: { enabled: true }, orderBy: { type: "asc" } },
        },
      });
      const select = {
        offerId: true,
        totalPrice: true,
        alertEligible: true,
        searchRun: { select: { priceCheckId: true } },
        offer: { select: { country: true, condition: true } },
      } as const;
      const toObservation = (o: {
        offerId: string;
        totalPrice: Prisma.Decimal;
        alertEligible: boolean;
        searchRun: { priceCheckId: string | null } | null;
        offer: { country: string; condition: string };
      }): Observation => ({
        offerId: o.offerId,
        totalPrice: money(o.totalPrice),
        eligible: o.alertEligible,
        country: o.offer.country,
        condition: o.offer.condition,
        checkId: o.searchRun?.priceCheckId ?? null,
      });

      const [current, history, previous] = await Promise.all([
        tx.priceObservation.findMany({
          where: { searchRun: { priceCheckId: locked.id } },
          select,
        }),
        // Only eligible observations count as price history (unknown shipping never does).
        tx.priceObservation.findMany({
          where: {
            alertEligible: true,
            searchRun: {
              trackedProductId: tracked.id,
              OR: [{ priceCheckId: null }, { priceCheckId: { not: locked.id } }],
            },
          },
          select,
        }),
        tx.priceCheck.findFirst({
          where: {
            trackedProductId: tracked.id,
            id: { not: locked.id },
            status: { in: ["COMPLETED", "PARTIAL"] },
            finishedAt: { not: null },
          },
          orderBy: [{ finishedAt: "desc" }, { id: "asc" }],
          select: { id: true },
        }),
      ]);

      const rules: RuleConfig[] = tracked.priceRules.map((r) => ({
        type: r.type,
        thresholdPrice: r.thresholdPrice ? money(r.thresholdPrice) : null,
        percentage: r.percentage ? money(r.percentage) : null,
      }));
      const result = evaluatePriceRules({
        userId: tracked.userId,
        trackedProductId: tracked.id,
        rules,
        current: current.map(toObservation),
        history: history.map(toObservation),
        previousCheckId: previous?.id ?? null,
        scope: { countries: tracked.countries, condition: tracked.product.condition },
      });

      const existing = new Set(
        (
          await tx.alert.findMany({
            where: { dedupeKey: { in: result.candidates.map((c) => c.dedupeKey) } },
            select: { dedupeKey: true },
          })
        ).map((a) => a.dedupeKey),
      );
      const fresh: AlertCandidate[] = [];
      for (const c of result.candidates) {
        if (!existing.has(c.dedupeKey)) {
          existing.add(c.dedupeKey);
          fresh.push(c);
        }
      }

      for (const c of fresh) {
        const alert = await tx.alert.create({
          data: {
            trackedProductId: tracked.id,
            offerId: c.offerId,
            ruleType: c.ruleType,
            observedPrice: c.observedPrice,
            thresholdPrice: c.thresholdPrice,
            dedupeKey: c.dedupeKey,
          },
        });
        const details = {
          alertId: alert.id,
          userId: tracked.userId,
          trackedProductId: tracked.id,
          productId: tracked.productId,
          offerId: c.offerId,
          priceCheckId: locked.id,
          ruleType: c.ruleType,
          observedPrice: c.observedPrice,
          thresholdPrice: c.thresholdPrice,
          referencePrice: c.referencePrice,
          changePercent: c.changePercent,
          message: c.message,
        };
        await tx.alertEvent.create({
          data: { alertId: alert.id, eventType: "created", payload: details },
        });
        // Transactional outbox: the notification is queued if and only if the alert exists.
        await tx.outboxEvent.create({
          data: { eventType: ALERT_CREATED_EVENT, aggregateId: alert.id, payload: details },
        });
      }

      const s = result.stats;
      await tx.priceCheck.update({
        where: { id: locked.id },
        data: {
          status: params.outcome,
          finishedAt: now,
          offersFound: s.offersCompared,
          offersEligible: s.offersEligible,
          bestOfferId: s.currentBest?.offerId ?? null,
          bestTotalPrice: s.currentBest?.totalPrice ?? null,
          previousBestPrice: s.previousBest,
          historicalLow: s.historicalLow,
          changePercent: s.changePercent,
          alertsCreated: fresh.length,
          errorMessage: params.errorMessage?.slice(0, 2000) ?? null,
        },
      });

      logger.info(
        {
          priceCheckId: locked.id,
          trackedProductId: tracked.id,
          bestTotalPrice: s.currentBest?.totalPrice ?? null,
          historicalLow: s.historicalLow,
          changePercent: s.changePercent,
          alertsCreated: fresh.length,
          alertsDeduplicated: result.candidates.length - fresh.length,
          ruleTypes: fresh.map((c) => c.ruleType),
        },
        "Price check evaluated",
      );
      return {
        checkId: locked.id,
        evaluated: true,
        alertsCreated: fresh.length,
        alertsDeduplicated: result.candidates.length - fresh.length,
        stats: s,
      };
    },
    { timeout: 30_000, maxWait: 30_000 },
  );
}
