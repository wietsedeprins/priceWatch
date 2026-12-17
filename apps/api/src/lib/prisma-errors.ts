import type { AppError } from "@pricewatch/shared";
import { ConflictError, LimitExceededError, NotFoundError } from "@pricewatch/shared";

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
  if (code === "P2002") return new ConflictError("Bestaat al");
  if (code === "P2025") return new NotFoundError();
  if (code === "P2003")
    return new ConflictError("Gerelateerde gegevens ontbreken of zijn in gebruik");
  return null;
}
