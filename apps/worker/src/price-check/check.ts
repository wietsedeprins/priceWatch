import { Prisma, type PrismaClient } from "@pricewatch/database";
import { OUTBOX_EVENTS, type CheckTrigger, type Logger } from "@pricewatch/shared";
import type { DiscoveryJobResult } from "../discovery/run-discovery.js";
import { evaluatePriceCheck, type EvaluationSummary } from "./evaluate.js";

export interface PriceCheckRunDeps {
  prisma: PrismaClient;
  logger: Logger;
  /** Discovery + persistence for one tracked product, linked to the price check. */
  discover: (params: {
    trackedProductId: string;
    jobKey: string;
    priceCheckId: string;
  }) => Promise<DiscoveryJobResult | null>;
}

export type PriceCheckRunResult =
  | { status: "skipped"; reason: string; priceCheckId?: string }
  | {
      status: "completed";
      priceCheckId: string;
      outcome: "COMPLETED" | "PARTIAL" | "FAILED";
      discovery: DiscoveryJobResult;
      evaluation: EvaluationSummary;
    };

/**
 * Run one price check: discover and store offers, then evaluate alert rules. The check is
 * keyed on `checkKey` (the queue job id), so a duplicated or retried job reuses the same
 * check: search runs are not stored twice (runKey), a finished check is not evaluated
 * again and alerts are deduplicated.
 */
export async function runPriceCheck(
  deps: PriceCheckRunDeps,
  params: { trackedProductId: string; checkKey: string; trigger: CheckTrigger },
): Promise<PriceCheckRunResult> {
  const { prisma, logger } = deps;
  const tracked = await prisma.trackedProduct.findUnique({
    where: { id: params.trackedProductId },
    select: { id: true, active: true, user: { select: { active: true } } },
  });
  if (!tracked || !tracked.active || !tracked.user.active) {
    return { status: "skipped", reason: "Tracked product missing or inactive" };
  }

  const check = await upsertCheck(prisma, params);
  if (check.status !== "RUNNING") {
    logger.info(
      { priceCheckId: check.id, checkKey: params.checkKey, status: check.status },
      "Price check already finished; duplicate execution ignored",
    );
    return { status: "skipped", reason: "Price check already finished", priceCheckId: check.id };
  }

  const discovery = await deps.discover({
    trackedProductId: params.trackedProductId,
    jobKey: `job:${params.checkKey}`,
    priceCheckId: check.id,
  });
  if (!discovery) return { status: "skipped", reason: "Tracked product missing or inactive" };

  const evaluation = await evaluatePriceCheck(prisma, logger, {
    checkId: check.id,
    outcome: discovery.status,
    errorMessage: discovery.status === "FAILED" ? "Geen enkele bron gaf resultaat" : null,
  });
  return {
    status: "completed",
    priceCheckId: check.id,
    outcome: discovery.status,
    discovery,
    evaluation,
  };
}

/** Create the check for this key, or reuse it (a retry increments `attempts`). */
async function upsertCheck(
  prisma: PrismaClient,
  params: { trackedProductId: string; checkKey: string; trigger: CheckTrigger },
) {
  const existing = await prisma.priceCheck.findUnique({ where: { checkKey: params.checkKey } });
  if (existing) {
    if (existing.status !== "RUNNING") return existing;
    return prisma.priceCheck.update({
      where: { id: existing.id },
      data: { attempts: { increment: 1 } },
    });
  }
  try {
    return await prisma.priceCheck.create({
      data: {
        trackedProductId: params.trackedProductId,
        checkKey: params.checkKey,
        trigger: params.trigger === "daily" ? "DAILY" : "MANUAL",
        status: "RUNNING",
      },
    });
  } catch (err) {
    // Created concurrently by a duplicate execution of the same job.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return prisma.priceCheck.findUniqueOrThrow({ where: { checkKey: params.checkKey } });
    }
    throw err;
  }
}

/**
 * After the last attempt of a check failed (worker `failed` event): mark the check FAILED
 * and, in the same transaction, queue a system-error notification for the product's user.
 * The outbox dedupe key makes this safe to call more than once.
 */
export async function markCheckFailed(
  prisma: PrismaClient,
  params: { checkKey: string; trackedProductId: string; message: string; now?: Date },
): Promise<void> {
  const now = params.now ?? new Date();
  await prisma.$transaction(async (tx) => {
    await tx.priceCheck.updateMany({
      where: { checkKey: params.checkKey, status: "RUNNING" },
      data: { status: "FAILED", finishedAt: now, errorMessage: params.message.slice(0, 2000) },
    });
    const tracked = await tx.trackedProduct.findUnique({
      where: { id: params.trackedProductId },
      select: { userId: true, product: { select: { name: true } } },
    });
    if (!tracked) return;
    await tx.outboxEvent.createMany({
      data: [
        {
          eventType: OUTBOX_EVENTS.systemError,
          aggregateId: params.trackedProductId,
          dedupeKey: `error_check_${params.checkKey}`,
          payload: {
            userId: tracked.userId,
            title: "Prijscontrole mislukt",
            // No stack traces or internals in notifications: a short, safe description.
            detail: `De prijscontrole van "${tracked.product.name}" is na meerdere pogingen mislukt. De volgende controle probeert het opnieuw.`,
            occurredAt: now.toISOString(),
          },
        },
      ],
      skipDuplicates: true,
    });
  });
}

/** Queue the daily e-mail report of a user (idempotent per user and day). */
export async function queueDailyReport(
  prisma: PrismaClient,
  params: { userId: string; checkDate: string },
): Promise<{ queued: boolean }> {
  const result = await prisma.outboxEvent.createMany({
    data: [
      {
        eventType: OUTBOX_EVENTS.dailyReport,
        aggregateId: params.userId,
        dedupeKey: `report_${params.userId}_${params.checkDate}`,
        payload: { userId: params.userId, date: params.checkDate },
      },
    ],
    skipDuplicates: true,
  });
  return { queued: result.count === 1 };
}
