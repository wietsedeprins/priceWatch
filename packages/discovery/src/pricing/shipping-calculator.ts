import { compareMoney } from "@pricewatch/shared";

/**
 * Shipping rule for delivery in Belgium, configured per retailer (e.g. from the retailer's
 * published shipping conditions). Only explicit, configured or source-stated values are used.
 */
export interface ShippingProfile {
  /** Standard shipping cost to Belgium. */
  cost: string;
  /** Free shipping from this order value (inclusive). */
  freeFrom?: string;
}

export type ShippingResolution =
  | { status: "KNOWN"; cost: string; basis: "SOURCE" | "FREE_THRESHOLD" | "RETAILER_PROFILE" }
  | { status: "UNKNOWN"; reason: string };

export interface ShippingInput {
  productPrice: string;
  /** Shipping to Belgium as stated by the source. */
  sourceShippingCost?: string;
  /** Free-shipping threshold stated by the source. */
  sourceFreeShippingThreshold?: string;
  /** Configured profile for this retailer (Belgium delivery). */
  profile?: ShippingProfile;
}

/**
 * Determine the shipping cost for delivery in Belgium.
 * Order: explicit source value -> free-shipping threshold -> configured retailer profile.
 * Anything else is UNKNOWN; it is never silently treated as 0.
 */
export function resolveShipping(input: ShippingInput): ShippingResolution {
  const { productPrice } = input;
  if (input.sourceShippingCost !== undefined) {
    return { status: "KNOWN", cost: input.sourceShippingCost, basis: "SOURCE" };
  }
  if (
    input.sourceFreeShippingThreshold !== undefined &&
    compareMoney(productPrice, input.sourceFreeShippingThreshold) >= 0
  ) {
    return { status: "KNOWN", cost: "0.00", basis: "FREE_THRESHOLD" };
  }
  if (input.profile) {
    const { freeFrom, cost } = input.profile;
    if (freeFrom !== undefined && compareMoney(productPrice, freeFrom) >= 0) {
      return { status: "KNOWN", cost: "0.00", basis: "FREE_THRESHOLD" };
    }
    return { status: "KNOWN", cost, basis: "RETAILER_PROFILE" };
  }
  return { status: "UNKNOWN", reason: "Verzendkosten naar België niet vermeld" };
}
