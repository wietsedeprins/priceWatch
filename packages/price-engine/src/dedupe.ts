import { moneyToCents } from "@pricewatch/shared";
import { createHash } from "node:crypto";

export type AlertRuleType =
  "BELOW_THRESHOLD" | "EQUALS_THRESHOLD" | "PERCENTAGE_DROP" | "NEW_LOWEST_PRICE" | "NEW_OFFER";

export interface DedupeKeyParts {
  userId: string;
  trackedProductId: string;
  offerId: string;
  ruleType: AlertRuleType;
  /** The observed total price that triggered the alert (the price level). */
  priceLevel: string;
  /** Rule parameters that change the meaning of the alert (threshold, reference price, %). */
  qualifiers?: (string | null | undefined)[];
}

/**
 * Deterministic dedupe key: the same user, product, offer, rule and price level always
 * map to the same key, so a retried or repeated check can never create a second alert
 * (alerts.dedupeKey is unique). Money is normalised to cents first ("9.9" == "9.90").
 */
export function buildDedupeKey(parts: DedupeKeyParts): string {
  const fields = [
    "v1",
    parts.userId,
    parts.trackedProductId,
    parts.offerId,
    parts.ruleType,
    moneyToCents(parts.priceLevel).toString(),
    ...(parts.qualifiers ?? []).map((q) => q ?? "-"),
  ];
  return createHash("sha256").update(fields.join("|")).digest("hex");
}
