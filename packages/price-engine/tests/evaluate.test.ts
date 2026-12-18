import { describe, expect, it } from "vitest";
import {
  assessAlertEligibility,
  buildDedupeKey,
  droppedByAtLeast,
  evaluatePriceRules,
  percentChange,
  type EvaluationInput,
  type Observation,
  type RuleConfig,
} from "../src/index.js";

const USER = "11111111-1111-4111-8111-111111111111";
const TP = "22222222-2222-4222-8222-222222222222";

function obs(
  offerId: string,
  totalPrice: string,
  checkId: string | null,
  extra: Partial<Observation> = {},
): Observation {
  return {
    offerId,
    totalPrice,
    eligible: true,
    country: "BE",
    condition: "NEW",
    checkId,
    ...extra,
  };
}

function input(
  rules: RuleConfig[],
  current: Observation[],
  history: Observation[] = [],
  previousCheckId: string | null = history.length > 0 ? "c1" : null,
): EvaluationInput {
  return {
    userId: USER,
    trackedProductId: TP,
    rules,
    current,
    history,
    previousCheckId,
    scope: { countries: ["BE", "NL", "DE", "FR"], condition: "NEW" },
  };
}

const below = (t: string): RuleConfig => ({ type: "BELOW_THRESHOLD", thresholdPrice: t });

describe("assessAlertEligibility", () => {
  it("accepts a verified, complete, in-stock EUR offer", () => {
    expect(
      assessAlertEligibility({
        verified: true,
        shippingKnown: true,
        currency: "EUR",
        inStock: true,
      }),
    ).toEqual({ eligible: true, reasons: [] });
  });

  it("rejects unknown shipping, unverified matches and other blockers", () => {
    const r = assessAlertEligibility({
      verified: false,
      shippingKnown: false,
      currency: "USD",
      inStock: false,
      priceIncludesVat: false,
      deliversToBelgium: false,
    });
    expect(r.eligible).toBe(false);
    expect(r.reasons).toEqual([
      "Productmatch niet geverifieerd",
      "Verzendkosten onbekend",
      "Valuta USD niet ondersteund",
      "Niet op voorraad",
      "Prijs exclusief btw",
      "Levert niet in België",
    ]);
  });

  it("treats unknown stock as eligible (only explicit out-of-stock blocks)", () => {
    expect(
      assessAlertEligibility({
        verified: true,
        shippingKnown: true,
        currency: "EUR",
        inStock: null,
      }).eligible,
    ).toBe(true);
  });
});

describe("percentage math (exact)", () => {
  it("computes signed changes with half-up rounding", () => {
    expect(percentChange("200.00", "150.00")).toBe("-25.00");
    expect(percentChange("100.00", "110.00")).toBe("10.00");
    expect(percentChange("3.00", "2.00")).toBe("-33.33");
    expect(percentChange("3.00", "1.00")).toBe("-66.67");
    expect(percentChange("100.00", "100.00")).toBe("0.00");
    expect(percentChange("0.00", "1.00")).toBeNull();
  });

  it("decides drops without floating point", () => {
    expect(droppedByAtLeast("100.00", "90.00", "10.00")).toBe(true);
    expect(droppedByAtLeast("100.00", "90.01", "10.00")).toBe(false);
    // 0.1 + 0.2 style traps: 33.33% of 3.00 is 0.9999 -> 2.00 is a 33.33% drop
    expect(droppedByAtLeast("3.00", "2.00", "33.33")).toBe(true);
    expect(droppedByAtLeast("3.00", "2.00", "33.34")).toBe(false);
    expect(droppedByAtLeast("100.00", "120.00", "5.00")).toBe(false);
  });
});

describe("buildDedupeKey", () => {
  const base = {
    userId: USER,
    trackedProductId: TP,
    offerId: "o1",
    ruleType: "BELOW_THRESHOLD" as const,
    priceLevel: "99.90",
  };

  it("is deterministic and normalises money", () => {
    expect(buildDedupeKey(base)).toBe(buildDedupeKey({ ...base, priceLevel: "99.9" }));
    expect(buildDedupeKey(base)).toMatch(/^[a-f0-9]{64}$/);
  });

  it("differs per user, product, offer, rule and price level", () => {
    const k = buildDedupeKey(base);
    expect(buildDedupeKey({ ...base, userId: "x" })).not.toBe(k);
    expect(buildDedupeKey({ ...base, trackedProductId: "x" })).not.toBe(k);
    expect(buildDedupeKey({ ...base, offerId: "o2" })).not.toBe(k);
    expect(buildDedupeKey({ ...base, ruleType: "EQUALS_THRESHOLD" })).not.toBe(k);
    expect(buildDedupeKey({ ...base, priceLevel: "99.89" })).not.toBe(k);
  });
});

describe("evaluatePriceRules - thresholds", () => {
  it("alerts when the best total price is below the threshold (threshold crossed)", () => {
    const r = evaluatePriceRules(
      input([below("100.00")], [obs("a", "105.00", "c2"), obs("b", "99.99", "c2")]),
    );
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0]).toMatchObject({
      ruleType: "BELOW_THRESHOLD",
      offerId: "b",
      observedPrice: "99.99",
      thresholdPrice: "100.00",
    });
    expect(r.candidates[0]!.message).toBe("Totaalprijs € 99,99 ligt onder je drempel van € 100,00");
  });

  it("does not alert when the threshold is not crossed", () => {
    expect(
      evaluatePriceRules(input([below("100.00")], [obs("a", "100.01", "c2")])).candidates,
    ).toEqual([]);
  });

  it("BELOW is strict, EQUALS triggers when the threshold is reached", () => {
    const at = [obs("a", "100.00", "c2")];
    expect(evaluatePriceRules(input([below("100.00")], at)).candidates).toHaveLength(0);
    const eq = evaluatePriceRules(
      input([{ type: "EQUALS_THRESHOLD", thresholdPrice: "100.00" }], at),
    );
    expect(eq.candidates.map((c) => c.ruleType)).toEqual(["EQUALS_THRESHOLD"]);
    expect(eq.candidates[0]!.message).toContain("bereikt");
  });

  it("never alerts on an offer with unknown shipping (stored as not eligible)", () => {
    const r = evaluatePriceRules(
      input(
        [below("100.00")],
        [obs("a", "50.00", "c2", { eligible: false }), obs("b", "120.00", "c2")],
      ),
    );
    expect(r.candidates).toEqual([]);
    expect(r.stats.currentBest).toEqual({ offerId: "b", totalPrice: "120.00" });
    expect(r.stats.offersCompared).toBe(2);
    expect(r.stats.offersEligible).toBe(1);
  });

  it("ignores offers outside the tracked countries or with another condition", () => {
    const r = evaluatePriceRules({
      ...input(
        [below("100.00")],
        [
          obs("a", "50.00", "c2", { country: "DE" }),
          obs("b", "60.00", "c2", { condition: "USED" }),
        ],
      ),
      scope: { countries: ["BE"], condition: "NEW" },
    });
    expect(r.candidates).toEqual([]);
    expect(r.stats.currentBest).toBeNull();
  });

  it("produces the same dedupe key for the same price on a later check", () => {
    const first = evaluatePriceRules(input([below("100.00")], [obs("a", "90.00", "c2")]));
    const again = evaluatePriceRules(
      input([below("100.00")], [obs("a", "90.00", "c3")], [obs("a", "90.00", "c2")], "c2"),
    );
    expect(again.candidates[0]!.dedupeKey).toBe(first.candidates[0]!.dedupeKey);
    // A further drop is a new price level and therefore a new alert.
    const lower = evaluatePriceRules(input([below("100.00")], [obs("a", "85.00", "c3")]));
    expect(lower.candidates[0]!.dedupeKey).not.toBe(first.candidates[0]!.dedupeKey);
  });
});

describe("evaluatePriceRules - history based rules", () => {
  const history = [obs("a", "120.00", "c1"), obs("b", "110.00", "c1"), obs("a", "100.00", "c0")];

  it("computes price statistics", () => {
    const r = evaluatePriceRules(input([], [obs("a", "99.00", "c2")], history));
    expect(r.stats).toMatchObject({
      currentBest: { offerId: "a", totalPrice: "99.00" },
      previousBest: "110.00",
      historicalLow: "100.00",
      lowestEver: "99.00",
      changePercent: "-10.00",
      isNewLow: true,
    });
  });

  it("PERCENTAGE_DROP compares with the previous check's best price", () => {
    const rule: RuleConfig = { type: "PERCENTAGE_DROP", percentage: "10.00" };
    const hit = evaluatePriceRules(input([rule], [obs("a", "99.00", "c2")], history));
    expect(hit.candidates).toHaveLength(1);
    expect(hit.candidates[0]).toMatchObject({ referencePrice: "110.00", changePercent: "-10.00" });
    expect(hit.candidates[0]!.message).toBe("Totaalprijs daalde 10,00% van € 110,00 naar € 99,00");
    const miss = evaluatePriceRules(input([rule], [obs("a", "99.01", "c2")], history));
    expect(miss.candidates).toEqual([]);
  });

  it("does not alert on a price increase", () => {
    const rules: RuleConfig[] = [
      below("100.00"),
      { type: "PERCENTAGE_DROP", percentage: "1.00" },
      { type: "NEW_LOWEST_PRICE" },
    ];
    const r = evaluatePriceRules(input(rules, [obs("a", "125.00", "c2")], history));
    expect(r.candidates).toEqual([]);
    expect(r.stats.changePercent).toBe("13.64");
    expect(r.stats.isNewLow).toBe(false);
  });

  it("NEW_LOWEST_PRICE only below the historical low, not when equal", () => {
    const rule: RuleConfig = { type: "NEW_LOWEST_PRICE" };
    expect(
      evaluatePriceRules(input([rule], [obs("a", "100.00", "c2")], history)).candidates,
    ).toEqual([]);
    const r = evaluatePriceRules(input([rule], [obs("b", "99.99", "c2")], history));
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0]).toMatchObject({ offerId: "b", referencePrice: "100.00" });
  });

  it("NEW_LOWEST_PRICE needs a history (the first check is not a 'new low')", () => {
    const r = evaluatePriceRules(input([{ type: "NEW_LOWEST_PRICE" }], [obs("a", "1.00", "c1")]));
    expect(r.candidates).toEqual([]);
  });

  it("history ignores ineligible observations (unknown shipping never sets a low)", () => {
    const r = evaluatePriceRules(
      input(
        [{ type: "NEW_LOWEST_PRICE" }],
        [obs("a", "90.00", "c2")],
        [obs("a", "50.00", "c1", { eligible: false }), obs("a", "100.00", "c1")],
      ),
    );
    expect(r.stats.historicalLow).toBe("100.00");
    expect(r.candidates).toHaveLength(1);
  });

  it("NEW_OFFER reports eligible offers never seen before, once there is a history", () => {
    const rule: RuleConfig = { type: "NEW_OFFER" };
    const r = evaluatePriceRules(
      input(
        [rule],
        [
          obs("a", "100.00", "c2"),
          obs("c", "130.00", "c2"),
          obs("d", "90.00", "c2", { eligible: false }),
        ],
        history,
      ),
    );
    expect(r.candidates.map((c) => c.offerId)).toEqual(["c"]);
    expect(evaluatePriceRules(input([rule], [obs("c", "130.00", "c1")])).candidates).toEqual([]);
  });

  it("is deterministic", () => {
    const rules: RuleConfig[] = [
      below("200.00"),
      { type: "NEW_LOWEST_PRICE" },
      { type: "NEW_OFFER" },
      { type: "PERCENTAGE_DROP", percentage: "5.00" },
    ];
    const cur = [obs("z", "95.00", "c2"), obs("y", "95.00", "c2")];
    const a = evaluatePriceRules(input(rules, cur, history));
    const b = evaluatePriceRules(input(rules, [...cur].reverse(), history));
    expect(a).toEqual(b);
    expect(a.stats.currentBest!.offerId).toBe("y"); // tie broken on offer id
  });
});
