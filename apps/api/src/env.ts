import {
  baseEnvSchema,
  databaseEnvSchema,
  defaultsEnvSchema,
  loadEnv,
  redisEnvSchema,
} from "@pricewatch/shared";
import { pushEnvSchema } from "@pricewatch/notifications";
import { z } from "zod";

export const apiEnvSchema = baseEnvSchema
  .extend(databaseEnvSchema.shape)
  .extend(redisEnvSchema.shape)
  .extend(defaultsEnvSchema.shape)
  .extend({
    API_HOST: z.string().default("0.0.0.0"),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    SESSION_TTL_HOURS: z.coerce
      .number()
      .int()
      .min(1)
      .max(24 * 90)
      .default(168),
    RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(300),
    RATE_LIMIT_LOGIN_MAX: z.coerce.number().int().min(1).default(10),
    /** Peers allowed to set X-Forwarded-For (proxy-addr list); default: private networks. */
    API_TRUST_PROXY: z
      .string()
      .regex(/^[\w.:/,\s-]+$/)
      .default("loopback,linklocal,uniquelocal"),
    /** Public app URL: its origin is allowed for browser mutations (CSRF check). */
    APP_URL: z.url({ protocol: /^https?$/ }).default("http://localhost:3000"),
    /** Extra allowed origins, comma-separated (e.g. a second domain). */
    API_ALLOWED_ORIGINS: z
      .string()
      .optional()
      .transform((v) =>
        v
          ? v
              .split(",")
              .map((o) => o.trim())
              .filter(Boolean)
          : [],
      ),
    // Only the public VAPID key: the private key is used by the notification worker alone.
    VAPID_PUBLIC_KEY: pushEnvSchema.shape.VAPID_PUBLIC_KEY,
    PUSH_ENDPOINT_HOSTS: pushEnvSchema.shape.PUSH_ENDPOINT_HOSTS,
  })
  .superRefine((env, ctx) => {
    // Session cookies are only marked Secure over HTTPS; production is always behind Caddy.
    if (env.NODE_ENV === "production" && !env.APP_URL.startsWith("https://")) {
      ctx.addIssue({
        code: "custom",
        path: ["APP_URL"],
        message: "Must use https:// in production",
      });
    }
  });

export type ApiEnv = z.infer<typeof apiEnvSchema>;

export const loadApiEnv = (source?: Record<string, string | undefined>): ApiEnv =>
  loadEnv(apiEnvSchema, source);
