import { AccessDeniedError } from "../safety/domain-policy.js";

/** Short, log-safe description of an error (no stack, no response bodies). */
export function errorMessage(err: unknown): string {
  if (err instanceof AccessDeniedError) return `toegang geweigerd (${err.reason}): ${err.message}`;
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.name === "AbortError") return "time-out";
    return err.message.slice(0, 300);
  }
  return String(err).slice(0, 300);
}
