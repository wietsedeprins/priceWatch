import { baseEnvSchema, databaseEnvSchema, loadEnv, redisEnvSchema } from "@pricewatch/shared";
import { z } from "zod";

export const workerEnvSchema = baseEnvSchema
  .extend(databaseEnvSchema.shape)
  .extend(redisEnvSchema.shape)
  .extend({
    NOTIFICATION_WORKER_HEALTH_PORT: z.coerce.number().int().min(1).max(65535).default(3003),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(2),
  });

export type WorkerEnv = z.infer<typeof workerEnvSchema>;
export const loadWorkerEnv = (source?: Record<string, string | undefined>): WorkerEnv =>
  loadEnv(workerEnvSchema, source);
