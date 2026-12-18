import { Prisma, type PrismaClient } from "@pricewatch/database";
import type { CheckTrigger, Logger } from "@pricewatch/shared";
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

/** Mark a check as failed after its last attempt (worker `failed` event). */
export async function markCheckFailed(
  prisma: PrismaClient,
  checkKey: string,
  message: string,
): Promise<void> {
  await prisma.priceCheck.updateMany({
    where: { checkKey, status: "RUNNING" },
    data: { status: "FAILED", finishedAt: new Date(), errorMessage: message.slice(0, 2000) },
  });
}
