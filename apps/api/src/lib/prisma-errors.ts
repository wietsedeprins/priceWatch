import type { AppError } from "@pricewatch/shared";
import {
  ConflictError,
  LimitExceededError,
  NotFoundError,
  ServiceUnavailableError,
} from "@pricewatch/shared";

/**
 * Prisma codes for an unreachable, timed-out or overloaded database (P1001 can't reach,
 * P1002 timeout, P1008 operation timeout, P1017 connection closed, P2024 pool timeout).
 */
const DATABASE_UNAVAILABLE = new Set(["P1001", "P1002", "P1008", "P1017", "P2024"]);

/**
 * Translate database errors into client-facing AppErrors.
 * Returns null for errors that are not recognised (they become a 500).
 */
export function mapDatabaseError(err: unknown): AppError | null {
  if (!(err instanceof Error)) return null;
  const code = (err as { code?: unknown }).code;
  const message = err.message ?? "";

  if (message.includes("PRODUCT_LIMIT_EXCEEDED")) {
    return new LimitExceededError("Limiet van actieve producten bereikt");
  }
  if (typeof code === "string" && DATABASE_UNAVAILABLE.has(code)) {
    // Generic message: never the host, port or connection string from the driver error.
    return new ServiceUnavailableError("Database tijdelijk niet beschikbaar");
  }
  if (code === "P2002") return new ConflictError("Bestaat al");
  if (code === "P2025") return new NotFoundError();
  if (code === "P2003")
    return new ConflictError("Gerelateerde gegevens ontbreken of zijn in gebruik");
  return null;
}
