import { describe, expect, it } from "vitest";
import { seriesCountries, toChartRows } from "./chart.js";
import { euro, isWebUrl, percent } from "./format.js";
import { isAllowedProxyCall } from "./proxy-routes.js";

const ID = "11111111-1111-4111-8111-111111111111";

describe("toChartRows", () => {
  it("pivots the series per day with a value per country and the best of the day", () => {
    const rows = toChartRows([
      { date: "2026-12-12", country: "DE", bestTotalPrice: "189.00" },
      { date: "2026-12-10", country: "BE", bestTotalPrice: "205.00" },
      { date: "2026-12-10", country: "DE", bestTotalPrice: "199.99" },
      { date: "2026-12-12", country: "BE", bestTotalPrice: "200.00" },
    ]);
    expect(rows).toEqual([
      { date: "2026-12-10", BE: 205, DE: 199.99, best: 199.99 },
      { date: "2026-12-12", DE: 189, BE: 200, best: 189 },
    ]);
  });

  it("keeps gaps (a country without data that day has no value) and orders countries", () => {
    const points = [
      { date: "2026-12-10", country: "FR" as const, bestTotalPrice: "10.10" },
      { date: "2026-12-11", country: "BE" as const, bestTotalPrice: "9.90" },
    ];
    expect(toChartRows(points)[0]).not.toHaveProperty("BE");
    expect(seriesCountries(points)).toEqual(["BE", "FR"]);
    expect(toChartRows([])).toEqual([]);
  });
});

describe("format", () => {
  it("formats euro amounts from decimal strings without float rounding", () => {
    expect(euro("1299.5")).toBe("€ 1.299,50");
    expect(euro("0.10")).toBe("€ 0,10");
    expect(euro("1234567.89")).toBe("€ 1.234.567,89");
    expect(euro("-6.00")).toBe("−€ 6,00");
    expect(euro(null)).toBe("—");
  });

  it("formats signed percentages", () => {
    expect(percent("-8.33")).toBe("−8,33%");
    expect(percent("2.50")).toBe("+2,50%");
    expect(percent(null)).toBe("—");
  });

  it("only treats http(s) URLs as links", () => {
    expect(isWebUrl("https://shop.example.be/p")).toBe(true);
    expect(isWebUrl("javascript:alert(1)")).toBe(false);
    expect(isWebUrl("data:text/html,x")).toBe(false);
  });
});

describe("BFF proxy allowlist", () => {
  it("allows the dashboard mutations", () => {
    expect(isAllowedProxyCall("POST", "products")).toBe(true);
    expect(isAllowedProxyCall("PATCH", `products/${ID}`)).toBe(true);
    expect(isAllowedProxyCall("POST", `products/${ID}/threshold`)).toBe(true);
    expect(isAllowedProxyCall("POST", `alerts/${ID}/resolve`)).toBe(true);
    expect(isAllowedProxyCall("GET", `products/${ID}/price-series`)).toBe(true);
  });

  it("refuses everything else (no open relay to the internal API)", () => {
    expect(isAllowedProxyCall("POST", "api-keys")).toBe(false);
    expect(isAllowedProxyCall("GET", "api-keys")).toBe(false);
    expect(isAllowedProxyCall("DELETE", "products")).toBe(false);
    expect(isAllowedProxyCall("PATCH", `products/${ID}/../../api-keys`)).toBe(false);
    expect(isAllowedProxyCall("POST", "auth/login")).toBe(false);
    expect(isAllowedProxyCall("GET", "products")).toBe(false);
  });
});
