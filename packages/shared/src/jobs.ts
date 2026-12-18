import { z } from "zod";

/**
 * Price-check queue contract, shared by the API (manual checks) and the worker.
 *
 * BullMQ custom job ids may not contain ":" and may not be plain integers, so every id
 * built here uses "_" as separator. A job id doubles as the idempotency key of a check:
 * adding a job whose id already exists (waiting, active or retained after completion)
 * is a no-op, and the worker stores results under that key exactly once.
 */
export const PRICE_CHECK_JOBS = {
  /** Fan-out for one user: one `check-product` job per active daily product. */
  dailyRun: "daily-run",
  /** Discovery + persistence + alert evaluation for one tracked product. */
  checkProduct: "check-product",
  /** Keeps the per-user Job Schedulers in line with user settings. */
  syncSchedulers: "sync-schedulers",
  /** Daily e-mail report of one user (queued by the daily run, delayed). */
  dailyReport: "daily-report",
  /** Nightly data retention (old sessions, logs, search runs, processed outbox events). */
  retention: "retention",
  /** Re-queues notification jobs that were lost from Redis (e.g. after a Redis data loss). */
  reconcileOutbox: "reconcile-outbox",
} as const;
export type PriceCheckJobName = (typeof PRICE_CHECK_JOBS)[keyof typeof PRICE_CHECK_JOBS];

export const checkTriggerSchema = z.enum(["daily", "manual"]);
export type CheckTrigger = z.infer<typeof checkTriggerSchema>;

export const checkProductJobSchema = z.object({
  trigger: checkTriggerSchema,
  trackedProductId: z.uuid(),
  /** Set for daily checks: the local calendar day (YYYY-MM-DD) the check belongs to. */
  checkDate: z.iso.date().optional(),
  requestedAt: z.iso.datetime().optional(),
  /** Who requested a manual check (audit/logging only). */
  requestedBy: z.string().max(200).optional(),
});
export type CheckProductJobData = z.infer<typeof checkProductJobSchema>;

export const dailyRunJobSchema = z.object({
  trigger: z.literal("daily"),
  userId: z.uuid(),
});
export type DailyRunJobData = z.infer<typeof dailyRunJobSchema>;

/** Scheduler id of a user's daily check ("daily-check_<userId>"). */
export const dailySchedulerId = (userId: string) => `daily-check_${userId}`;
export const DAILY_SCHEDULER_PREFIX = "daily-check_";
export const SYNC_SCHEDULER_ID = "sync-schedulers";
export const RETENTION_SCHEDULER_ID = "retention";
export const RECONCILE_OUTBOX_SCHEDULER_ID = "reconcile-outbox";
/** Nightly retention at 03:30 local time (outside the 07:00 daily checks). */
export const RETENTION_CRON = "30 3 * * *";
export const RECONCILE_OUTBOX_INTERVAL_MS = 10 * 60_000;

/** One daily check per product per local calendar day, whatever the number of runs. */
export const dailyCheckJobId = (trackedProductId: string, checkDate: string) =>
  `check_${trackedProductId}_${checkDate.replaceAll("-", "")}`;

/** Manual checks are deduplicated per minute (double clicks, retried API calls). */
export const MANUAL_CHECK_BUCKET_MS = 60_000;
export const manualCheckJobId = (trackedProductId: string, now: Date) =>
  `manual_${trackedProductId}_${Math.floor(now.getTime() / MANUAL_CHECK_BUCKET_MS)}`;

/** Default retry policy for price-check jobs (exponential backoff: 30 s, 60 s, 120 s, ...). */
export const PRICE_CHECK_JOB_OPTIONS = {
  attempts: 4,
  backoff: { type: "exponential", delay: 30_000 },
  removeOnComplete: { age: 8 * 24 * 3600, count: 5000 },
  removeOnFail: { age: 30 * 24 * 3600 },
} as const;

/** "HH:MM" (user_settings.dailyCheckTime) as a 5-field cron pattern ("07:00" -> "0 7 * * *"). */
export function dailyCronPattern(time: string): string {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!match) throw new RangeError(`Invalid daily check time: ${time}`);
  return `${Number(match[2])} ${Number(match[1])} * * *`;
}

/** True when the IANA time zone is known to the runtime (Intl). */
export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The calendar day (YYYY-MM-DD) of an instant in a time zone. */
export function localDate(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Payload of a notification job: the outbox event to deliver (Sprint 4 sends it). */
export const notificationJobSchema = z.object({ outboxEventId: z.uuid() });
export type NotificationJobPayload = z.infer<typeof notificationJobSchema>;

export const dailyReportJobSchema = z.object({ userId: z.uuid(), checkDate: z.iso.date() });
export type DailyReportJobData = z.infer<typeof dailyReportJobSchema>;
/** One daily report per user per local day. */
export const dailyReportJobId = (userId: string, checkDate: string) =>
  `report_${userId}_${checkDate.replaceAll("-", "")}`;
/** The report is sent this long after the daily run, when the checks are done. */
export const DAILY_REPORT_DELAY_MS = 90 * 60_000;

/** Outbox event types (written in the same transaction as the change they announce). */
export const OUTBOX_EVENTS = {
  alertCreated: "alert.created",
  dailyReport: "report.daily",
  systemError: "system.error",
  test: "notification.test",
} as const;
export type OutboxEventType = (typeof OUTBOX_EVENTS)[keyof typeof OUTBOX_EVENTS];
