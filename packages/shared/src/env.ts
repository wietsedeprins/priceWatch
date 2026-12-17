import { z } from "zod";
import { SUPPORTED_COUNTRIES } from "./constants.js";

/** Variables every Node service shares. */
export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  LOG_PRETTY: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});

export const databaseEnvSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
});

export const redisEnvSchema = z.object({
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
});

export const defaultsEnvSchema = z.object({
  DEFAULT_TIMEZONE: z.string().min(1).default("Europe/Brussels"),
  DEFAULT_CURRENCY: z.string().length(3).default("EUR"),
  DEFAULT_PRODUCT_LIMIT: z.coerce.number().int().positive().max(1000).default(25),
  DEFAULT_COUNTRIES: z
    .string()
    .default("BE,NL,DE,FR")
    .transform((v) => v.split(",").map((c) => c.trim().toUpperCase()))
    .pipe(z.array(z.enum(SUPPORTED_COUNTRIES)).min(1)),
  DAILY_CHECK_CRON: z.string().min(1).default("0 7 * * *"),
});

export class EnvValidationError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid environment configuration:\n  - ${issues.join("\n  - ")}`);
    this.name = "EnvValidationError";
  }
}

/**
 * Parse and validate environment variables. Throws with a readable list of
 * problems. Secret values are never included in the error message.
 */
export function loadEnv<S extends z.ZodType>(
  schema: S,
  source: Record<string, string | undefined> = process.env,
): z.infer<S> {
  // Treat empty strings as "not set" so defaults apply for blank .env entries.
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ""));
  const result = schema.safeParse(cleaned);
  if (!result.success) {
    throw new EnvValidationError(
      result.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    );
  }
  return result.data;
}
