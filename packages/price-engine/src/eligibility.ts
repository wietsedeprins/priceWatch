/**
 * Whether an observed offer may trigger an alert. Only a verified product match with a
 * complete, known total price for delivery in Belgium qualifies; a match score alone is
 * never enough, and unknown shipping can never produce a confirmed threshold alert.
 */
export interface EligibilityInput {
  /** Accepted by discovery with a match score at or above the verification threshold. */
  verified: boolean;
  /** Shipping to Belgium is known (the total price is complete). */
  shippingKnown: boolean;
  currency: string;
  inStock?: boolean | null;
  priceIncludesVat?: boolean | null;
  deliversToBelgium?: boolean | null;
}

export interface Eligibility {
  eligible: boolean;
  /** Dutch reasons why the offer cannot alert (empty when eligible). */
  reasons: string[];
}

export const ALERT_CURRENCY = "EUR";

export function assessAlertEligibility(input: EligibilityInput): Eligibility {
  const reasons: string[] = [];
  if (!input.verified) reasons.push("Productmatch niet geverifieerd");
  if (!input.shippingKnown) reasons.push("Verzendkosten onbekend");
  if (input.currency !== ALERT_CURRENCY) reasons.push(`Valuta ${input.currency} niet ondersteund`);
  if (input.inStock === false) reasons.push("Niet op voorraad");
  if (input.priceIncludesVat === false) reasons.push("Prijs exclusief btw");
  if (input.deliversToBelgium === false) reasons.push("Levert niet in België");
  return { eligible: reasons.length === 0, reasons };
}
