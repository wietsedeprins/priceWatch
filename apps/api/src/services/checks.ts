import type { Prisma, PrismaClient } from "@pricewatch/database";
import {
  ConflictError,
  NotFoundError,
  PRICE_CHECK_JOB_OPTIONS,
  PRICE_CHECK_JOBS,
  ServiceUnavailableError,
  manualCheckJobId,
  type CheckProductJobData,
} from "@pricewatch/shared";
import type { AuthContext } from "../auth/context.js";
import { writeAudit } from "../lib/audit.js";
import { decimalToString, iso } from "../lib/serialize.js";

type Actor = Pick<AuthContext, "userId" | "actor">;

/** The part of a BullMQ Queue the API needs (injected; tests pass a fake). */
export interface CheckQueue {
  add(
    name: string,
    data: CheckProductJobData,
    opts: { jobId: string } & Record<string, unknown>,
  ): Promise<unknown>;
  getJob(jobId: string): Promise<unknown>;
}

export interface QueuedCheck {
  productId: string;
  jobId: string;
  /** False when an identical request was already queued in the same minute. */
  queued: boolean;
}

async function enqueue(
  queue: CheckQueue,
  actor: Actor,
  trackedProductId: string,
  now: Date,
): Promise<QueuedCheck> {
  const jobId = manualCheckJobId(trackedProductId, now);
  if (await queue.getJob(jobId)) return { productId: trackedProductId, jobId, queued: false };
  await queue.add(
    PRICE_CHECK_JOBS.checkProduct,
    {
      trigger: "manual",
      trackedProductId,
      requestedAt: now.toISOString(),
      requestedBy: actor.actor,
    },
    { ...PRICE_CHECK_JOB_OPTIONS, jobId },
  );
  return { productId: trackedProductId, jobId, queued: true };
}

function requireQueue(queue: CheckQueue | undefined): CheckQueue {
  if (!queue) throw new ServiceUnavailableError("Prijscontroles zijn niet beschikbaar");
  return queue;
}

/** "Controleer nu" for one active product of the user. */
export async function requestProductCheck(
  prisma: PrismaClient,
  queue: CheckQueue | undefined,
  actor: Actor,
  id: string,
  now = new Date(),
): Promise<QueuedCheck> {
  const q = requireQueue(queue);
  const tracked = await prisma.trackedProduct.findFirst({
    where: { id, userId: actor.userId },
    select: { id: true, active: true },
  });
  if (!tracked) throw new NotFoundError("Product niet gevonden");
  if (!tracked.active) throw new ConflictError("Product is niet actief");
  const result = await enqueue(q, actor, tracked.id, now);
  if (result.queued) {
    await writeAudit(prisma, actor, {
      action: "product.check_requested",
      entityType: "TrackedProduct",
      entityId: tracked.id,
      metadata: { jobId: result.jobId },
    });
  }
  return result;
}

/** "Controleer alles": a manual check of every active product of the user. */
export async function requestAllChecks(
  prisma: PrismaClient,
  queue: CheckQueue | undefined,
  actor: Actor,
  now = new Date(),
): Promise<{ requested: number; queued: number; checks: QueuedCheck[] }> {
  const q = requireQueue(queue);
  const products = await prisma.trackedProduct.findMany({
    where: { userId: actor.userId, active: true },
    select: { id: true },
    orderBy: { addedAt: "asc" },
  });
  const checks: QueuedCheck[] = [];
  for (const p of products) checks.push(await enqueue(q, actor, p.id, now));
  const queued = checks.filter((c) => c.queued).length;
  if (queued > 0) {
    await writeAudit(prisma, actor, {
      action: "product.check_all_requested",
      entityType: "TrackedProduct",
      metadata: { queued },
    });
  }
  return { requested: checks.length, queued, checks };
}

type CheckRow = Prisma.PriceCheckGetPayload<object>;

export function toCheckDto(c: CheckRow) {
  return {
    id: c.id,
    trigger: c.trigger,
    status: c.status,
    attempts: c.attempts,
    offersFound: c.offersFound,
    offersEligible: c.offersEligible,
    bestOfferId: c.bestOfferId,
    bestTotalPrice: decimalToString(c.bestTotalPrice),
    previousBestPrice: decimalToString(c.previousBestPrice),
    historicalLow: decimalToString(c.historicalLow),
    changePercent: decimalToString(c.changePercent),
    alertsCreated: c.alertsCreated,
    errorMessage: c.errorMessage,
    startedAt: iso(c.startedAt),
    finishedAt: iso(c.finishedAt),
  };
}

export async function listChecks(
  prisma: PrismaClient,
  userId: string,
  id: string,
  page: { skip: number; take: number },
) {
  const tracked = await prisma.trackedProduct.findFirst({
    where: { id, userId },
    select: { id: true },
  });
  if (!tracked) throw new NotFoundError("Product niet gevonden");
  const where = { trackedProductId: tracked.id };
  const [rows, total] = await prisma.$transaction([
    prisma.priceCheck.findMany({
      where,
      orderBy: [{ startedAt: "desc" }, { id: "asc" }],
      skip: page.skip,
      take: page.take,
    }),
    prisma.priceCheck.count({ where }),
  ]);
  return { rows: rows.map(toCheckDto), total };
}

/**
 * Price statistics of a tracked product from its most recent finished check: current
 * best total price, change versus the previous check and the lowest price ever seen.
 * Only alert-eligible prices (verified, known shipping) count.
 */
export async function priceStats(prisma: PrismaClient, trackedProductId: string) {
  const [last, lastFinished] = await Promise.all([
    prisma.priceCheck.findFirst({
      where: { trackedProductId },
      orderBy: [{ startedAt: "desc" }, { id: "asc" }],
      select: { status: true, startedAt: true, finishedAt: true },
    }),
    prisma.priceCheck.findFirst({
      where: { trackedProductId, status: { in: ["COMPLETED", "PARTIAL"] } },
      orderBy: [{ finishedAt: "desc" }, { id: "asc" }],
    }),
  ]);
  if (!last) return null;
  let lowestEver = lastFinished?.historicalLow ?? null;
  const best = lastFinished?.bestTotalPrice ?? null;
  if (best && (!lowestEver || best.lessThan(lowestEver))) lowestEver = best;
  return {
    bestTotalPrice: decimalToString(best),
    bestOfferId: lastFinished?.bestOfferId ?? null,
    previousBestPrice: decimalToString(lastFinished?.previousBestPrice),
    changePercent: decimalToString(lastFinished?.changePercent),
    lowestEver: decimalToString(lowestEver),
    lastCheckedAt: iso(lastFinished?.finishedAt),
    lastCheckStatus: last.status,
    lastCheckStartedAt: iso(last.startedAt),
  };
}
