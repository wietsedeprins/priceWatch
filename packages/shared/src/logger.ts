import { pino, type Logger, type LoggerOptions } from "pino";

export type { Logger } from "pino";

export interface CreateLoggerOptions {
  service: string;
  level?: string;
  pretty?: boolean;
  /** Write to stderr (required for MCP STDIO transport, where stdout carries the protocol). */
  stderr?: boolean;
}

/** Keys that must never be written to logs. */
export const REDACT_PATHS = [
  "password",
  "passwordHash",
  "*.password",
  "*.passwordHash",
  "req.headers.authorization",
  "req.headers.cookie",
  "headers.authorization",
  "apiKey",
  "*.apiKey",
  "token",
  "*.token",
];

export function createLogger(opts: CreateLoggerOptions): Logger {
  const options: LoggerOptions = {
    name: opts.service,
    level: opts.level ?? "info",
    base: { service: opts.service },
    redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
    timestamp: pino.stdTimeFunctions.isoTime,
  };
  const fd = opts.stderr ? 2 : 1;
  if (opts.pretty) {
    return pino({
      ...options,
      transport: { target: "pino-pretty", options: { destination: fd, colorize: true } },
    });
  }
  return pino(options, pino.destination({ fd, sync: false }));
}
