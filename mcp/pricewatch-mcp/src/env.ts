import { baseEnvSchema, loadEnv } from "@pricewatch/shared";
import { z } from "zod";

const csv = z
  .string()
  .default("")
  .transform((v) =>
    v
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );

export const mcpEnvSchema = baseEnvSchema
  .extend({
    MCP_TRANSPORT: z.enum(["stdio", "http"]).default("stdio"),
    MCP_HOST: z.string().default("0.0.0.0"),
    MCP_PORT: z.coerce.number().int().min(1).max(65535).default(3005),
    PRICEWATCH_API_URL: z.url().default("http://localhost:3001"),
    /** STDIO only: the key of the local user. The HTTP transport uses each caller's own key. */
    PRICEWATCH_API_KEY: z.string().optional(),
    APP_URL: z.url().optional(),
    /** Accepted Host headers for HTTP (default: host of APP_URL). */
    MCP_ALLOWED_HOSTS: csv,
    /** Accepted Origin headers for browser-based MCP clients (default: origin of APP_URL). */
    MCP_ALLOWED_ORIGINS: csv,
    /** Default: true in production (Caddy sets X-Forwarded-Proto). */
    MCP_REQUIRE_HTTPS: z.enum(["true", "false"]).optional(),
    MCP_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(10_000).default(60),
  })
  .transform((env) => {
    const appUrl = env.APP_URL ? new URL(env.APP_URL) : null;
    return {
      ...env,
      MCP_ALLOWED_HOSTS: env.MCP_ALLOWED_HOSTS.length
        ? env.MCP_ALLOWED_HOSTS.map((h) => h.toLowerCase())
        : appUrl
          ? [appUrl.host.toLowerCase()]
          : [],
      MCP_ALLOWED_ORIGINS: env.MCP_ALLOWED_ORIGINS.length
        ? env.MCP_ALLOWED_ORIGINS
        : appUrl
          ? [appUrl.origin]
          : [],
      MCP_REQUIRE_HTTPS: env.MCP_REQUIRE_HTTPS
        ? env.MCP_REQUIRE_HTTPS === "true"
        : env.NODE_ENV === "production",
    };
  });

export type McpEnv = z.infer<typeof mcpEnvSchema>;
export const loadMcpEnv = (source?: Record<string, string | undefined>): McpEnv =>
  loadEnv(mcpEnvSchema, source);
