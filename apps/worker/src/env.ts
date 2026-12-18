import { discoveryEnvSchema } from "@pricewatch/discovery";
import { baseEnvSchema, databaseEnvSchema, loadEnv, redisEnvSchema } from "@pricewatch/shared";
import { z } from "zod";

const days = (fallback: number) => z.coerce.number().int().min(0).max(3650).default(fallback);

export const workerEnvSchema = baseEnvSchema
  .extend(databaseEnvSchema.shape)
  .extend(redisEnvSchema.shape)
  .extend(discoveryEnvSchema.shape)
  .extend({
    WORKER_HEALTH_PORT: z.coerce.number().int().min(1).max(65535).default(3002),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(2),
    /** Upper bound of one price check; the per-product lock expires after this. */
    PRICE_CHECK_LOCK_TTL_MS: z.coerce
      .number()
      .int()
      .min(60_000)
      .max(6 * 3600_000)
      .default(30 * 60_000),
    // Data retention in days (0 = keep forever); see docs/OPERATIONS_MANUAL.md.
    RETENTION_SESSIONS_DAYS: days(30),
    RETENTION_API_KEYS_DAYS: days(90),
    RETENTION_AUDIT_DAYS: days(365),
    RETENTION_NOTIFICATION_LOGS_DAYS: days(180),
    RETENTION_SEARCH_RUNS_DAYS: days(90),
    RETENTION_PRICE_CHECKS_DAYS: days(180),
    RETENTION_OUTBOX_DAYS: days(30),
    RETENTION_PRICE_HISTORY_DAYS: days(0),
  })
  .superRefine((env, ctx) => {
    // A delivery log must outlive its outbox event, or a re-queued event could resend.
    const outbox = env.RETENTION_OUTBOX_DAYS;
    const logs = env.RETENTION_NOTIFICATION_LOGS_DAYS;
    if (logs > 0 && (outbox === 0 || outbox > logs)) {
      ctx.addIssue({
        code: "custom",
        path: ["RETENTION_OUTBOX_DAYS"],
        message: "Must be between 1 and RETENTION_NOTIFICATION_LOGS_DAYS",
      });
    }
    if (outbox > 0 && outbox < 7) {
      ctx.addIssue({
        code: "custom",
        path: ["RETENTION_OUTBOX_DAYS"],
        message: "Must be at least 7 days (outbox recovery looks back 6 days)",
      });
    }
    if (env.SEARCH_PROVIDER === "brave" && !env.SEARCH_API_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["SEARCH_API_KEY"],
        message: "Required when SEARCH_PROVIDER=brave",
      });
    }
    if (env.SEARCH_PROVIDER === "mock" && env.NODE_ENV === "production") {
      ctx.addIssue({
        code: "custom",
        path: ["SEARCH_PROVIDER"],
        message: "The mock provider is not allowed in production",
      });
    }
  });

export type WorkerEnv = z.infer<typeof workerEnvSchema>;
export const loadWorkerEnv = (source?: Record<string, string | undefined>): WorkerEnv =>
  loadEnv(workerEnvSchema, source);

/** The retention policy from the environment. */
export const retentionPolicy = (env: WorkerEnv) => ({
  sessionsDays: env.RETENTION_SESSIONS_DAYS,
  apiKeysDays: env.RETENTION_API_KEYS_DAYS,
  auditDays: env.RETENTION_AUDIT_DAYS,
  notificationLogsDays: env.RETENTION_NOTIFICATION_LOGS_DAYS,
  searchRunsDays: env.RETENTION_SEARCH_RUNS_DAYS,
  priceChecksDays: env.RETENTION_PRICE_CHECKS_DAYS,
  outboxDays: env.RETENTION_OUTBOX_DAYS,
  priceObservationsDays: env.RETENTION_PRICE_HISTORY_DAYS,
});
