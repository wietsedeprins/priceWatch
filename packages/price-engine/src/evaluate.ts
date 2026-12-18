import { compareMoney, moneyToCents } from "@pricewatch/shared";
import { buildDedupeKey, type AlertRuleType } from "./dedupe.js";
import { droppedByAtLeast, minMoney, percentChange, percentToHundredths } from "./math.js";

/** A configured, enabled price rule of a tracked product. */
export interface RuleConfig {
  type: AlertRuleType;
  /** BELOW_THRESHOLD / EQUALS_THRESHOLD: amount as a two-decimal string. */
  thresholdPrice?: string | null;
  /** PERCENTAGE_DROP: percentage as a two-decimal string ("10.00"). */
  percentage?: string | null;
}

/** One stored price observation of an offer (total price incl. known shipping). */
export interface Observation {
  offerId: string;
  totalPrice: string;
  /** Stored alert eligibility (verified, shipping known, EUR, in stock, VAT incl., BE). */
  eligible: boolean;
  country: string;
  condition: string;
  /** The price check the observation belongs to (null for observations before Sprint 3). */
  checkId: string | null;
}

export interface EvaluationInput {
  userId: string;
  trackedProductId: string;
  rules: RuleConfig[];
  /** Observations stored by the current check. */
  current: Observation[];
  /** Observations of earlier checks of the same tracked product. */
  history: Observation[];
  /** The most recent earlier completed check (reference for percentage changes). */
  previousCheckId: string | null;
  /** Only offers in these countries and with this condition are compared. */
  scope: { countries: readonly string[]; condition: string };
}

export interface BestPrice {
  offerId: string;
  totalPrice: string;
}

export interface PriceStats {
  /** Lowest eligible total price of this check. */
  currentBest: BestPrice | null;
  /** Lowest eligible total price of the previous check. */
  previousBest: string | null;
  /** Lowest eligible total price of all earlier checks (excluding this one). */
  historicalLow: string | null;
  /** Lowest eligible total price ever, including this check. */
  lowestEver: string | null;
  /** Signed change of the best price versus the previous check, e.g. "-12.50". */
  changePercent: string | null;
  isNewLow: boolean;
  offersCompared: number;
  offersEligible: number;
}

export interface AlertCandidate {
  ruleType: AlertRuleType;
  offerId: string;
  observedPrice: string;
  thresholdPrice: string | null;
  referencePrice: string | null;
  changePercent: string | null;
  dedupeKey: string;
  /** Short Dutch description for notifications and the alert log. */
  message: string;
}

export interface EvaluationResult {
  stats: PriceStats;
  candidates: AlertCandidate[];
}

const euro = (amount: string) => `€ ${amount.replace(".", ",")}`;

/** Lowest total per offer (an offer can be observed by several providers in one check). */
function bestPerOffer(observations: Observation[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const o of observations) {
    const known = out.get(o.offerId);
    if (known === undefined || compareMoney(o.totalPrice, known) < 0)
      out.set(o.offerId, o.totalPrice);
  }
  return out;
}

function lowest(perOffer: Map<string, string>): BestPrice | null {
  let best: BestPrice | null = null;
  // Deterministic tie-break on offer id.
  for (const [offerId, totalPrice] of [...perOffer].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!best || compareMoney(totalPrice, best.totalPrice) < 0) best = { offerId, totalPrice };
  }
  return best;
}

/**
 * Evaluate the alert rules of one tracked product after a price check. Pure and
 * deterministic: the same input always yields the same candidates and dedupe keys.
 *
 * Only eligible observations within the product's countries and condition count, both
 * for the current prices and for the history. Rules:
 * - BELOW_THRESHOLD: best total price < threshold.
 * - EQUALS_THRESHOLD: best total price <= threshold (threshold reached).
 * - PERCENTAGE_DROP: best total price dropped >= percentage versus the previous check.
 * - NEW_LOWEST_PRICE: best total price < the lowest price of all earlier checks.
 * - NEW_OFFER: an offer seen for the first time, once the product has a price history.
 */
export function evaluatePriceRules(input: EvaluationInput): EvaluationResult {
  const inScope = (o: Observation) =>
    input.scope.countries.includes(o.country) && o.condition === input.scope.condition;
  const currentInScope = input.current.filter(inScope);
  const currentEligible = currentInScope.filter((o) => o.eligible);
  const historyEligible = input.history.filter((o) => o.eligible && inScope(o));

  const perOffer = bestPerOffer(currentEligible);
  const currentBest = lowest(perOffer);
  const previousBest = input.previousCheckId
    ? minMoney(
        historyEligible.filter((o) => o.checkId === input.previousCheckId).map((o) => o.totalPrice),
      )
    : null;
  const historicalLow = minMoney(historyEligible.map((o) => o.totalPrice));
  const isNewLow =
    currentBest !== null &&
    historicalLow !== null &&
    compareMoney(currentBest.totalPrice, historicalLow) < 0;
  const changePercent =
    currentBest && previousBest ? percentChange(previousBest, currentBest.totalPrice) : null;
  const lowestEver = minMoney(
    [historicalLow, currentBest?.totalPrice].filter((v): v is string => v != null),
  );

  const stats: PriceStats = {
    currentBest,
    previousBest,
    historicalLow,
    lowestEver,
    changePercent,
    isNewLow,
    offersCompared: new Set(currentInScope.map((o) => o.offerId)).size,
    offersEligible: perOffer.size,
  };

  const candidates: AlertCandidate[] = [];
  const key = (
    ruleType: AlertRuleType,
    offerId: string,
    priceLevel: string,
    qualifiers: (string | null)[] = [],
  ) =>
    buildDedupeKey({
      userId: input.userId,
      trackedProductId: input.trackedProductId,
      offerId,
      ruleType,
      priceLevel,
      qualifiers,
    });

  for (const rule of input.rules) {
    switch (rule.type) {
      case "BELOW_THRESHOLD":
      case "EQUALS_THRESHOLD": {
        if (!currentBest || !rule.thresholdPrice) break;
        const cmp = compareMoney(currentBest.totalPrice, rule.thresholdPrice);
        const hit = rule.type === "BELOW_THRESHOLD" ? cmp < 0 : cmp <= 0;
        if (!hit) break;
        const threshold = rule.thresholdPrice;
        candidates.push({
          ruleType: rule.type,
          offerId: currentBest.offerId,
          observedPrice: currentBest.totalPrice,
          thresholdPrice: threshold,
          referencePrice: null,
          changePercent,
          dedupeKey: key(rule.type, currentBest.offerId, currentBest.totalPrice, [
            moneyToCents(threshold).toString(),
          ]),
          message:
            rule.type === "BELOW_THRESHOLD"
              ? `Totaalprijs ${euro(currentBest.totalPrice)} ligt onder je drempel van ${euro(threshold)}`
              : `Totaalprijs ${euro(currentBest.totalPrice)} heeft je drempel van ${euro(threshold)} bereikt`,
        });
        break;
      }
      case "PERCENTAGE_DROP": {
        if (!currentBest || !previousBest || !rule.percentage) break;
        if (percentToHundredths(rule.percentage) <= 0n) break;
        if (!droppedByAtLeast(previousBest, currentBest.totalPrice, rule.percentage)) break;
        candidates.push({
          ruleType: rule.type,
          offerId: currentBest.offerId,
          observedPrice: currentBest.totalPrice,
          thresholdPrice: null,
          referencePrice: previousBest,
          changePercent,
          dedupeKey: key(rule.type, currentBest.offerId, currentBest.totalPrice, [
            moneyToCents(previousBest).toString(),
            percentToHundredths(rule.percentage).toString(),
          ]),
          message: `Totaalprijs daalde ${(changePercent ?? "?").replace("-", "").replace(".", ",")}% van ${euro(previousBest)} naar ${euro(currentBest.totalPrice)}`,
        });
        break;
      }
      case "NEW_LOWEST_PRICE": {
        if (!currentBest || !historicalLow || !isNewLow) break;
        candidates.push({
          ruleType: rule.type,
          offerId: currentBest.offerId,
          observedPrice: currentBest.totalPrice,
          thresholdPrice: null,
          referencePrice: historicalLow,
          changePercent,
          dedupeKey: key(rule.type, currentBest.offerId, currentBest.totalPrice),
          message: `Nieuwe laagste prijs: ${euro(currentBest.totalPrice)} (vorige laagste ${euro(historicalLow)})`,
        });
        break;
      }
      case "NEW_OFFER": {
        // Without a price history every offer would be "new": the first check only builds it.
        if (historyEligible.length === 0) break;
        const known = new Set(historyEligible.map((o) => o.offerId));
        for (const [offerId, totalPrice] of [...perOffer].sort(([a], [b]) => (a < b ? -1 : 1))) {
          if (known.has(offerId)) continue;
          candidates.push({
            ruleType: rule.type,
            offerId,
            observedPrice: totalPrice,
            thresholdPrice: null,
            referencePrice: currentBest?.totalPrice ?? null,
            changePercent: null,
            dedupeKey: key(rule.type, offerId, totalPrice),
            message: `Nieuw aanbod gevonden voor ${euro(totalPrice)}`,
          });
        }
        break;
      }
    }
  }
  return { stats, candidates };
}
