import type { PrismaClient } from "@pricewatch/database";
import type { Logger, NotificationJobPayload } from "@pricewatch/shared";
import type { Queue } from "bullmq";

export const OUTBOX_BATCH_SIZE = 50;
export const OUTBOX_INTERVAL_MS = 5_000;

export type OutboxQueue = Pick<Queue, "add">;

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
            jobId: notificationJobId(row.id),
            attempts: 5,
            backoff: { type: "exponential", delay: 30_000 },
            removeOnComplete: { age: 7 * 24 * 3600 },
            removeOnFail: { age: 30 * 24 * 3600 },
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
