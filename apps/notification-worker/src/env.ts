import { pushEnvSchema, smtpEnvSchema } from "@pricewatch/notifications";
import { baseEnvSchema, databaseEnvSchema, loadEnv, redisEnvSchema } from "@pricewatch/shared";
import { z } from "zod";

export const workerEnvSchema = baseEnvSchema
  .extend(databaseEnvSchema.shape)
  .extend(redisEnvSchema.shape)
  .extend(smtpEnvSchema.shape)
  .extend(pushEnvSchema.shape)
  .extend({
    NOTIFICATION_WORKER_HEALTH_PORT: z.coerce.number().int().min(1).max(65535).default(3003),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(2),
    /** Public app URL used in e-mail links and push notifications. */
    APP_URL: z.url({ protocol: /^https?$/ }).default("http://localhost:3000"),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && env.SMTP_INSECURE) {
      ctx.addIssue({
        code: "custom",
        path: ["SMTP_INSECURE"],
        message: "Plaintext SMTP is not allowed in production",
      });
    }
    const vapid = [env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY, env.VAPID_SUBJECT];
    if (vapid.some(Boolean) && !vapid.every(Boolean)) {
      ctx.addIssue({
        code: "custom",
        path: ["VAPID_PRIVATE_KEY"],
        message: "Set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT together",
      });
    }
  });

export type WorkerEnv = z.infer<typeof workerEnvSchema>;
export const loadWorkerEnv = (source?: Record<string, string | undefined>): WorkerEnv =>
  loadEnv(workerEnvSchema, source);
