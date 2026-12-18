import { describe, expect, it } from "vitest";
import {
  buildQueries,
  canonicalizeUrl,
  computeTotalPrice,
  COUNTRY_PROFILES,
  identifyRetailer,
  parsePrice,
  registrableDomain,
  resolveShipping,
  SEARCH_COUNTRIES,
} from "../src/index.js";

describe("price parsing", () => {
  it.each([
    ["1.299,99 €", "1299.99"],
    ["€ 1,299.99", "1299.99"],
    ["1 299,99 EUR", "1299.99"],
    ["1\u00a0299,99\u00a0€", "1299.99"],
    ["199,-", "199.00"],
    ["1299.-", "1299.00"],
    ["199.9", "199.90"],
    ["1.299", "1299.00"],
    ["1,299", "1299.00"],
    ["0,99", "0.99"],
    [199.99, "199.99"],
    [42, "42.00"],
  ])("parses %s", (input, expected) => {
    expect(parsePrice(input)).toBe(expected);
  });

  it.each([
    ["10 - 20 €"],
    ["-5,00"],
    ["gratis"],
    ["1,2,3"],
    ["12.345,678"],
    [""],
    [Number.NaN],
    [null],
    [-1],
  ])("refuses ambiguous or invalid price %s", (input) => {
    expect(parsePrice(input)).toBeNull();
  });
});

describe("shipping and total price", () => {
  it("uses an explicit shipping cost", () => {
    const s = resolveShipping({ productPrice: "100.00", sourceShippingCost: "4.95" });
    expect(computeTotalPrice("100.00", s)).toMatchObject({
      shippingCost: "4.95",
      totalPrice: "104.95",
      complete: true,
    });
  });

  it("applies a free-shipping threshold (inclusive) and a retailer profile", () => {
    expect(
      resolveShipping({ productPrice: "50.00", sourceFreeShippingThreshold: "50.00" }),
    ).toMatchObject({ cost: "0.00" });
    expect(
      resolveShipping({ productPrice: "49.99", profile: { cost: "5.95", freeFrom: "50.00" } }),
    ).toMatchObject({
      cost: "5.95",
      basis: "RETAILER_PROFILE",
    });
    expect(
      resolveShipping({ productPrice: "50.00", profile: { cost: "5.95", freeFrom: "50.00" } }),
    ).toMatchObject({
      cost: "0.00",
      basis: "FREE_THRESHOLD",
    });
  });

  it("keeps unknown shipping UNKNOWN and never adds 0 silently", () => {
    const s = resolveShipping({ productPrice: "49.99", sourceFreeShippingThreshold: "50.00" });
    expect(s.status).toBe("UNKNOWN");
    const total = computeTotalPrice("49.99", s, "1.50");
    expect(total).toEqual({
      productPrice: "49.99",
      shippingCost: null,
      extraCosts: "1.50",
      totalPrice: "51.49",
      complete: false,
    });
  });

  it("adds mandatory extra costs exactly", () => {
    const s = resolveShipping({ productPrice: "0.10", sourceShippingCost: "0.20" });
    expect(computeTotalPrice("0.10", s, "0.05").totalPrice).toBe("0.35");
  });
});

describe("country profiles and queries", () => {
  it("defines BE (nl+fr), NL (nl), DE (de) and FR (fr) in EUR", () => {
    expect(SEARCH_COUNTRIES).toEqual(["BE", "NL", "DE", "FR"]);
    expect(COUNTRY_PROFILES.BE.languages).toEqual(["nl", "fr"]);
    expect(COUNTRY_PROFILES.NL.languages).toEqual(["nl"]);
    expect(COUNTRY_PROFILES.DE.languages).toEqual(["de"]);
    expect(COUNTRY_PROFILES.FR.languages).toEqual(["fr"]);
    expect(Object.values(COUNTRY_PROFILES).every((p) => p.currency === "EUR")).toBe(true);
  });

  it("builds an EAN query with a translated fallback per language", () => {
    const target = {
      name: "Sony WH-1000XM5",
      brand: "Sony",
      model: "WH-1000XM5",
      ean: "8712345678906",
      condition: "NEW" as const,
    };
    const be = buildQueries(target, "BE");
    expect(be.map((q) => [q.language, q.text, q.fallbackText])).toEqual([
      ["nl", "8712345678906", "Sony WH-1000XM5 kopen"],
      ["fr", "8712345678906", "Sony WH-1000XM5 acheter"],
    ]);
    expect(buildQueries(target, "DE")[0]!.fallbackText).toBe("Sony WH-1000XM5 kaufen");
    expect(buildQueries(target, "NL")).toHaveLength(1);
  });

  it("uses the name when there is no valid EAN and translates the condition", () => {
    const [q] = buildQueries(
      { name: "Dyson V15 Detect", ean: "123", condition: "REFURBISHED" },
      "FR",
    );
    expect(q!.text).toBe("Dyson V15 Detect reconditionne");
    expect(q!.ean).toBeUndefined();
  });
});

describe("URLs and retailer identity", () => {
  it("canonicalises URLs for deduplication", () => {
    expect(canonicalizeUrl("https://WWW.Shop.be/p/1/?utm_source=x&b=2&a=1&gclid=abc#reviews")).toBe(
      "https://www.shop.be/p/1?a=1&b=2",
    );
    expect(canonicalizeUrl("ftp://shop.be/x")).toBeNull();
  });

  it("identifies retailers by registrable domain and country by TLD", () => {
    expect(registrableDomain("www.m.coolblue.be")).toBe("coolblue.be");
    expect(identifyRetailer("https://www.coolblue.be/nl/product/1", "NL")).toMatchObject({
      domain: "coolblue.be",
      name: "Coolblue",
      country: "BE",
    });
    expect(
      identifyRetailer("https://www.bol.com/be/p/1", "BE", "Some marketplace seller"),
    ).toMatchObject({
      name: "bol",
      country: "BE",
    });
    expect(identifyRetailer("https://shop.example.com/x", "DE", "Example Shop")).toMatchObject({
      name: "Example Shop",
      country: "DE",
    });
  });
});
