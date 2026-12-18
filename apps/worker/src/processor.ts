import {
  checkProductJobSchema,
  dailyReportJobSchema,
  dailyRunJobSchema,
  PRICE_CHECK_JOBS,
  type CheckTrigger,
  type Logger,
} from "@pricewatch/shared";
import { UnrecoverableError, type Job } from "bullmq";
import type { ZodType } from "zod";
import type { PriceCheckRunResult } from "./price-check/check.js";
import { acquireCheckLock, releaseCheckLock, type LockRedis } from "./price-check/lock.js";

export type PriceCheckResult =
  | PriceCheckRunResult
  | { status: "fanned-out"; checkDate: string | null; enqueued: number }
  | { status: "synced"; upserted: number; unchanged: number; removed: number }
  | { status: "report-queued"; queued: boolean }
  | { status: "retention"; deleted: Record<string, number> }
  | { status: "reconciled"; checked: number; requeued: number };

export interface PriceCheckDeps {
  /** Discovery, persistence and alert evaluation for one tracked product. */
  runCheck: (params: {
    trackedProductId: string;
    checkKey: string;
    trigger: CheckTrigger;
  }) => Promise<PriceCheckRunResult>;
  /** Daily fan-out for one user. */
  enqueueDailyChecks: (
    userId: string,
    scheduledAt: Date,
  ) => Promise<{ checkDate: string | null; enqueued: number }>;
  syncSchedulers: () => Promise<{ upserted: number; unchanged: number; removed: number }>;
  /** Writes the daily-report outbox event (the notification worker renders and sends it). */
  queueDailyReport?: (userId: string, checkDate: string) => Promise<{ queued: boolean }>;
  /** Nightly data retention. */
  retention?: () => Promise<Record<string, number>>;
  /** Re-queue notification jobs that are missing from Redis. */
  reconcileOutbox?: () => Promise<{ checked: number; requeued: number }>;
  /** Per-product lock (Redis). Without it checks are not serialised (unit tests). */
  lock?: { redis: LockRedis; ttlMs: number };
}

type ProcessorJob = Pick<Job, "id" | "name" | "data"> & {
  opts?: { prevMillis?: number };
  timestamp?: number;
};

function parse<T>(schema: ZodType<T>, job: ProcessorJob): T {
  const parsed = schema.safeParse(job.data);
  // An invalid payload never becomes valid by retrying.
  if (!parsed.success) throw new UnrecoverableError(`Invalid ${job.name} payload`);
  return parsed.data;
}

/**
 * The moment a scheduler job was planned for (BullMQ stores it as `prevMillis`), so a
 * daily run that starts late or is retried still belongs to its own calendar day.
 */
export function scheduledAt(job: ProcessorJob, now = Date.now()): Date {
  return new Date(job.opts?.prevMillis ?? job.timestamp ?? now);
}

/**
 * Price-check queue processor. Job types:
 * - `daily-run` (from a user's Job Scheduler): enqueue one check per active daily product;
 * - `check-product` (daily or manual): run one price check under a per-product lock;
 * - `sync-schedulers` (maintenance): align Job Schedulers with user settings.
 * The job id is the idempotency key of a check, so retries and duplicates are harmless.
 */
export function createPriceCheckProcessor(logger: Logger, deps: PriceCheckDeps) {
  return async (job: ProcessorJob): Promise<PriceCheckResult> => {
    switch (job.name) {
      case PRICE_CHECK_JOBS.dailyRun: {
        const data = parse(dailyRunJobSchema, job);
        const at = scheduledAt(job);
        logger.info({ jobId: job.id, userId: data.userId, scheduledAt: at }, "Daily run started");
        return { status: "fanned-out", ...(await deps.enqueueDailyChecks(data.userId, at)) };
      }
      case PRICE_CHECK_JOBS.dailyReport: {
        const data = parse(dailyReportJobSchema, job);
        if (!deps.queueDailyReport) return { status: "report-queued", queued: false };
        return {
          status: "report-queued",
          ...(await deps.queueDailyReport(data.userId, data.checkDate)),
        };
      }
      case PRICE_CHECK_JOBS.retention:
        return { status: "retention", deleted: deps.retention ? await deps.retention() : {} };
      case PRICE_CHECK_JOBS.reconcileOutbox:
        return {
          status: "reconciled",
          ...(deps.reconcileOutbox ? await deps.reconcileOutbox() : { checked: 0, requeued: 0 }),
        };
      case PRICE_CHECK_JOBS.syncSchedulers:
        return { status: "synced", ...(await deps.syncSchedulers()) };
      case PRICE_CHECK_JOBS.checkProduct: {
        const data = parse(checkProductJobSchema, job);
        const checkKey = job.id ?? `${data.trackedProductId}_${data.requestedAt ?? Date.now()}`;
        const log = {
          jobId: job.id,
          trigger: data.trigger,
          trackedProductId: data.trackedProductId,
        };
        logger.info(log, "Price check started");
        const lock = deps.lock;
        if (
          lock &&
          !(await acquireCheckLock(lock.redis, data.trackedProductId, checkKey, lock.ttlMs))
        ) {
          logger.info(log, "Another check of this product is running; skipped");
          return { status: "skipped", reason: "Another check of this product is running" };
        }
        try {
          const result = await deps.runCheck({
            trackedProductId: data.trackedProductId,
            checkKey,
            trigger: data.trigger,
          });
          logger.info({ ...log, status: result.status }, "Price check finished");
          return result;
        } finally {
          if (lock) await releaseCheckLock(lock.redis, data.trackedProductId, checkKey);
        }
      }
      default:
        throw new UnrecoverableError(`Unknown price-check job: ${job.name}`);
    }
  };
}
