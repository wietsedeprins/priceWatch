import type { PrismaClient } from "@pricewatch/database";
import type { Logger, NotificationJobPayload } from "@pricewatch/shared";
import type { Queue } from "bullmq";

export const OUTBOX_BATCH_SIZE = 50;
export const OUTBOX_INTERVAL_MS = 5_000;

export type OutboxQueue = Pick<Queue, "add">;

/** Retry policy of a notification job; completed jobs stay 7 days (see reconcileOutbox). */
export const NOTIFICATION_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: "exponential", delay: 30_000 },
  removeOnComplete: { age: 7 * 24 * 3600 },
  removeOnFail: { age: 30 * 24 * 3600 },
} as const;

/** Notification job id per outbox event: queueing the same event twice is a no-op. */
export const notificationJobId = (outboxEventId: string) => `outbox_${outboxEventId}`;

/**
 * Transactional outbox relay: move unprocessed outbox events to the notifications queue.
 * Rows are claimed with FOR UPDATE SKIP LOCKED, so several relays never handle the same
 * event concurrently. The job id is derived from the event id, so an event that is queued
 * but not yet marked processed (crash in between) is not delivered twice.
 */
export async function relayOutbox(
  prisma: PrismaClient,
  queue: OutboxQueue,
  logger: Logger,
  batchSize = OUTBOX_BATCH_SIZE,
): Promise<{ relayed: number; failed: number }> {
  return prisma.$transaction(
    async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; eventType: string }[]>`
        SELECT "id", "eventType" FROM "outbox_events"
        WHERE "processedAt" IS NULL
        ORDER BY "createdAt", "id"
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED`;
      let relayed = 0;
      let failed = 0;
      for (const row of rows) {
        try {
          const payload: NotificationJobPayload = { outboxEventId: row.id };
          await queue.add(row.eventType, payload, {
            ...NOTIFICATION_JOB_OPTIONS,
            jobId: notificationJobId(row.id),
          });
          await tx.outboxEvent.update({
            where: { id: row.id },
            data: { processedAt: new Date(), attempts: { increment: 1 }, lastError: null },
          });
          relayed++;
        } catch (err) {
          failed++;
          await tx.outboxEvent.update({
            where: { id: row.id },
            data: { attempts: { increment: 1 }, lastError: String(err).slice(0, 1000) },
          });
          logger.warn({ outboxEventId: row.id, err }, "Outbox event could not be queued");
        }
      }
      if (relayed > 0) logger.info({ relayed, failed }, "Outbox events relayed");
      return { relayed, failed };
    },
    { timeout: 30_000 },
  );
}

/** Run the relay periodically; one run at a time. Returns a stop function. */
export function startOutboxRelay(
  prisma: PrismaClient,
  queue: OutboxQueue,
  logger: Logger,
  intervalMs = OUTBOX_INTERVAL_MS,
): () => Promise<void> {
  let running: Promise<unknown> | null = null;
  const tick = () => {
    if (running) return;
    running = relayOutbox(prisma, queue, logger)
      .catch((err) => logger.error({ err }, "Outbox relay failed"))
      .finally(() => {
        running = null;
      });
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  tick();
  return async () => {
    clearInterval(timer);
    await running;
  };
}

/** Events relayed longer ago than this whose job is gone are considered lost. */
export const RECONCILE_MIN_AGE_MS = 10 * 60_000;
/** Younger than the 7-day retention of completed jobs: a missing job really is lost. */
export const RECONCILE_MAX_AGE_MS = 6 * 24 * 3600_000;

/**
 * Outbox recovery after a Redis data loss (restore from an older snapshot, flushed volume):
 * events marked processed whose notification job no longer exists in the queue are queued
 * again under the same job id. Delivery is idempotent per delivery key, so a notification
 * that was already sent is never sent twice; only missing deliveries happen.
 */
export async function reconcileOutbox(
  prisma: PrismaClient,
  queue: Pick<Queue, "add" | "getJob">,
  logger: Logger,
  now = new Date(),
  limit = 500,
): Promise<{ checked: number; requeued: number }> {
  const rows = await prisma.outboxEvent.findMany({
    where: {
      processedAt: {
        not: null,
        lt: new Date(now.getTime() - RECONCILE_MIN_AGE_MS),
        gt: new Date(now.getTime() - RECONCILE_MAX_AGE_MS),
      },
    },
    select: { id: true, eventType: true },
    orderBy: { processedAt: "desc" },
    take: limit,
  });
  let requeued = 0;
  for (const row of rows) {
    const jobId = notificationJobId(row.id);
    if (await queue.getJob(jobId)) continue;
    const payload: NotificationJobPayload = { outboxEventId: row.id };
    await queue.add(row.eventType, payload, { ...NOTIFICATION_JOB_OPTIONS, jobId });
    requeued++;
  }
  if (requeued > 0) {
    logger.warn({ checked: rows.length, requeued }, "Lost notification jobs queued again");
  }
  return { checked: rows.length, requeued };
}
