import { discoveryEnvSchema } from "@pricewatch/discovery";
import { baseEnvSchema, databaseEnvSchema, loadEnv, redisEnvSchema } from "@pricewatch/shared";
import { z } from "zod";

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
  })
  .superRefine((env, ctx) => {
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
