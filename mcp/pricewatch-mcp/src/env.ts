import { baseEnvSchema, loadEnv } from "@pricewatch/shared";
import { z } from "zod";

export const mcpEnvSchema = baseEnvSchema.extend({
  MCP_TRANSPORT: z.enum(["stdio", "http"]).default("stdio"),
  MCP_HOST: z.string().default("0.0.0.0"),
  MCP_PORT: z.coerce.number().int().min(1).max(65535).default(3005),
  PRICEWATCH_API_URL: z.url().default("http://localhost:3001"),
  PRICEWATCH_API_KEY: z.string().optional(),
});

export type McpEnv = z.infer<typeof mcpEnvSchema>;
export const loadMcpEnv = (source?: Record<string, string | undefined>): McpEnv =>
  loadEnv(mcpEnvSchema, source);
