import { describe, expect, it } from "vitest";
import { normalizeMoney, percentageSchema, positiveMoneySchema } from "./money.js";
import { isValidGtin, normalizeGtin } from "./identifiers.js";
import { paginated, paginationQuerySchema, queryBoolean, toSkipTake } from "./pagination.js";

describe("normalizeMoney", () => {
  it.each([
    ["100", "100.00"],
    ["99.9", "99.90"],
    ["0.05", "0.05"],
    [" 12,50 ", "12.50"],
    [199.99, "199.99"],
    [100, "100.00"],
  ])("%s -> %s", (input, expected) => {
    expect(normalizeMoney(input)).toBe(expected);
  });

  it.each(["-1", "1.234", "abc", "", "01.00", "1e3", Number.NaN, Infinity, 1e21, -5, 0.001])(
    "rejects %s",
    (input) => {
      expect(normalizeMoney(input)).toBeNull();
    },
  );

  it("positive and percentage schemas enforce ranges", () => {
    expect(positiveMoneySchema.safeParse("0").success).toBe(false);
    expect(positiveMoneySchema.parse(0.1)).toBe("0.10");
    expect(percentageSchema.parse(10)).toBe("10.00");
    expect(percentageSchema.safeParse(100.01).success).toBe(false);
    expect(percentageSchema.safeParse(0).success).toBe(false);
  });
});

describe("GTIN", () => {
  it.each(["4006381333931", "73513537", "036000291452", "10614141000415", "5449000000996"])(
    "accepts %s",
    (v) => expect(isValidGtin(v)).toBe(true),
  );
  it.each(["4006381333932", "1234567", "abcdefghijklm", "400638133393"])("rejects %s", (v) =>
    expect(isValidGtin(v)).toBe(false),
  );
  it("normalises separators", () => expect(normalizeGtin("4006-381 333931")).toBe("4006381333931"));
});

describe("pagination", () => {
  it("parses defaults and limits", () => {
    expect(paginationQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
    expect(paginationQuerySchema.safeParse({ pageSize: "500" }).success).toBe(false);
    expect(toSkipTake({ page: 3, pageSize: 10 })).toEqual({ skip: 20, take: 10 });
    expect(paginated([1], 21, { page: 1, pageSize: 10 }).pagination.totalPages).toBe(3);
    expect(queryBoolean.parse("1")).toBe(true);
  });
});

describe("money arithmetic", () => {
  it("adds exactly without floating point errors", async () => {
    const { addMoney } = await import("./money.js");
    expect(addMoney("0.10", "0.20")).toBe("0.30");
    expect(addMoney("199.99", "4.95")).toBe("204.94");
    expect(addMoney("1", "0.05", "2.5")).toBe("3.55");
    expect(addMoney()).toBe("0.00");
  });

  it("compares amounts and rejects invalid input", async () => {
    const { compareMoney, moneyToCents, centsToMoney } = await import("./money.js");
    expect(compareMoney("10.00", "9.99")).toBe(1);
    expect(compareMoney("10", "10.00")).toBe(0);
    expect(compareMoney("0.99", "1")).toBe(-1);
    expect(() => moneyToCents("-1")).toThrow(RangeError);
    expect(centsToMoney(5n)).toBe("0.05");
    expect(() => centsToMoney(-1n)).toThrow(RangeError);
  });
});
