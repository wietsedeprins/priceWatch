import type { PrismaClient } from "@pricewatch/database";
import {
  DAILY_SCHEDULER_PREFIX,
  DEFAULT_TIMEZONE,
  PRICE_CHECK_JOB_OPTIONS,
  PRICE_CHECK_JOBS,
  SYNC_SCHEDULER_ID,
  RECONCILE_OUTBOX_INTERVAL_MS,
  RECONCILE_OUTBOX_SCHEDULER_ID,
  RETENTION_CRON,
  RETENTION_SCHEDULER_ID,
  dailyCheckJobId,
  dailyReportJobId,
  DAILY_REPORT_DELAY_MS,
  dailyCronPattern,
  dailySchedulerId,
  isValidTimeZone,
  localDate,
  type CheckProductJobData,
  type DailyReportJobData,
  type DailyRunJobData,
  type Logger,
} from "@pricewatch/shared";
import type { Queue } from "bullmq";

/** Queue surface used here (a BullMQ Queue fits; tests can pass a fake). */
export type SchedulerQueue = Pick<
  Queue,
  "upsertJobScheduler" | "getJobSchedulers" | "removeJobScheduler" | "addBulk"
>;

const DEFAULT_TIME = "07:00";
export const SCHEDULER_SYNC_INTERVAL_MS = 5 * 60_000;

export interface DailySchedule {
  pattern: string;
  tz: string;
}

/**
 * The daily schedule of a user from user_settings (default 07:00 Europe/Brussels).
 * Cron patterns are evaluated in the user's IANA time zone, so the wall-clock time stays
 * the same across daylight saving time changes.
 */
export function dailyScheduleFor(
  settings: { timezone: string; dailyCheckTime: string } | null,
  logger?: Logger,
): DailySchedule {
  let tz = settings?.timezone ?? DEFAULT_TIMEZONE;
  if (!isValidTimeZone(tz)) {
    logger?.warn({ timezone: tz }, "Invalid time zone in user settings; using default");
    tz = DEFAULT_TIMEZONE;
  }
  let pattern: string;
  try {
    pattern = dailyCronPattern(settings?.dailyCheckTime ?? DEFAULT_TIME);
  } catch {
    logger?.warn({ time: settings?.dailyCheckTime }, "Invalid daily check time; using default");
    pattern = dailyCronPattern(DEFAULT_TIME);
  }
  return { pattern, tz };
}

/**
 * Keep one BullMQ Job Scheduler per active user with active daily products in line with
 * the database (upsertJobScheduler is idempotent; unchanged schedulers are left alone so
 * their next run is not touched). Schedulers of users without daily products are removed.
 */
export async function syncDailySchedulers(
  prisma: PrismaClient,
  queue: SchedulerQueue,
  logger: Logger,
): Promise<{ upserted: number; unchanged: number; removed: number }> {
  const users = await prisma.user.findMany({
    where: { active: true, trackedProducts: { some: { active: true, frequency: "DAILY" } } },
    select: { id: true, settings: { select: { timezone: true, dailyCheckTime: true } } },
  });
  const existing = new Map(
    (await queue.getJobSchedulers(0, -1, true)).map((s) => [s.key, s] as const),
  );
  const desired = new Set<string>();
  let upserted = 0;
  let unchanged = 0;
  for (const user of users) {
    const id = dailySchedulerId(user.id);
    desired.add(id);
    const schedule = dailyScheduleFor(user.settings, logger);
    const current = existing.get(id);
    if (current && current.pattern === schedule.pattern && current.tz === schedule.tz) {
      unchanged++;
      continue;
    }
    const data: DailyRunJobData = { trigger: "daily", userId: user.id };
    await queue.upsertJobScheduler(id, schedule, {
      name: PRICE_CHECK_JOBS.dailyRun,
      data,
      opts: { attempts: 3, backoff: { type: "exponential", delay: 60_000 } },
    });
    upserted++;
    logger.info({ schedulerId: id, ...schedule }, "Daily check scheduler upserted");
  }
  let removed = 0;
  for (const key of existing.keys()) {
    if (key.startsWith(DAILY_SCHEDULER_PREFIX) && !desired.has(key)) {
      await queue.removeJobScheduler(key);
      removed++;
      logger.info({ schedulerId: key }, "Daily check scheduler removed");
    }
  }
  return { upserted, unchanged, removed };
}

interface FixedScheduler {
  id: string;
  repeat: { every: number } | { pattern: string; tz: string };
  name: string;
}

/** Schedulers that always exist: scheduler sync, nightly retention and outbox recovery. */
export const MAINTENANCE_SCHEDULERS: FixedScheduler[] = [
  {
    id: SYNC_SCHEDULER_ID,
    repeat: { every: SCHEDULER_SYNC_INTERVAL_MS },
    name: PRICE_CHECK_JOBS.syncSchedulers,
  },
  {
    id: RETENTION_SCHEDULER_ID,
    repeat: { pattern: RETENTION_CRON, tz: DEFAULT_TIMEZONE },
    name: PRICE_CHECK_JOBS.retention,
  },
  {
    id: RECONCILE_OUTBOX_SCHEDULER_ID,
    repeat: { every: RECONCILE_OUTBOX_INTERVAL_MS },
    name: PRICE_CHECK_JOBS.reconcileOutbox,
  },
];

const sameRepeat = (
  current: { every?: number | string | null; pattern?: string | null; tz?: string | null },
  repeat: FixedScheduler["repeat"],
) =>
  "every" in repeat
    ? Number(current.every) === repeat.every
    : current.pattern === repeat.pattern && current.tz === repeat.tz;

/**
 * Create the maintenance schedulers that are missing or changed. Existing ones are left
 * alone (re-upserting an "every" scheduler would move its next run). The worker calls this
 * at start and periodically, so the schedulers come back by themselves after Redis lost its
 * data; the sync job then restores the daily schedulers of every user.
 */
export async function ensureMaintenanceSchedulers(
  queue: Pick<Queue, "upsertJobScheduler" | "getJobScheduler">,
  logger?: Logger,
): Promise<{ created: number }> {
  let created = 0;
  for (const scheduler of MAINTENANCE_SCHEDULERS) {
    const current = await queue.getJobScheduler(scheduler.id);
    if (current && sameRepeat(current, scheduler.repeat)) continue;
    await queue.upsertJobScheduler(scheduler.id, scheduler.repeat, {
      name: scheduler.name,
      data: {},
      opts: { attempts: 1, removeOnComplete: { count: 50 }, removeOnFail: { count: 50 } },
    });
    created++;
    logger?.info({ schedulerId: scheduler.id }, "Maintenance scheduler created");
  }
  return { created };
}

/**
 * The daily run of one user: enqueue a check for every active daily product. Job ids
 * contain the local calendar day, so a repeated or retried daily run (or two schedulers
 * firing on the same day) never checks a product twice that day.
 */
export async function enqueueDailyChecks(
  prisma: PrismaClient,
  queue: Pick<Queue, "addBulk">,
  logger: Logger,
  params: { userId: string; scheduledAt: Date },
): Promise<{ checkDate: string | null; enqueued: number }> {
  const user = await prisma.user.findUnique({
    where: { id: params.userId },
    select: {
      active: true,
      settings: { select: { timezone: true, dailyCheckTime: true, dailyReport: true } },
      trackedProducts: {
        where: { active: true, frequency: "DAILY" },
        select: { id: true },
        orderBy: { addedAt: "asc" },
      },
    },
  });
  if (!user || !user.active) {
    logger.info({ userId: params.userId }, "Daily run skipped: user missing or inactive");
    return { checkDate: null, enqueued: 0 };
  }
  const { tz } = dailyScheduleFor(user.settings, logger);
  const checkDate = localDate(params.scheduledAt, tz);
  const jobs = user.trackedProducts.map((p) => {
    const data: CheckProductJobData = {
      trigger: "daily",
      trackedProductId: p.id,
      checkDate,
      requestedAt: params.scheduledAt.toISOString(),
    };
    return {
      name: PRICE_CHECK_JOBS.checkProduct,
      data,
      opts: { ...PRICE_CHECK_JOB_OPTIONS, jobId: dailyCheckJobId(p.id, checkDate) },
    };
  });
  if (jobs.length > 0) await queue.addBulk(jobs);
  if (user.settings?.dailyReport && jobs.length > 0) {
    const data: DailyReportJobData = { userId: params.userId, checkDate };
    await queue.addBulk([
      {
        name: PRICE_CHECK_JOBS.dailyReport,
        data,
        opts: {
          ...PRICE_CHECK_JOB_OPTIONS,
          jobId: dailyReportJobId(params.userId, checkDate),
          delay: DAILY_REPORT_DELAY_MS,
        },
      },
    ]);
  }
  logger.info({ userId: params.userId, checkDate, enqueued: jobs.length }, "Daily checks enqueued");
  return { checkDate, enqueued: jobs.length };
}
