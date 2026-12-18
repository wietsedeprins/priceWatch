import { describe, expect, it } from "vitest";
import {
  compareGtin,
  compareModel,
  detectConditionInText,
  detectVariantConflicts,
  evaluateMatch,
  extractVariantAttributes,
  looksLikeAccessory,
  type DiscoveredOffer,
  type ProductTarget,
} from "../src/index.js";

const EAN = "8712345678906";
const OTHER_EAN = "8712345678913";

const target: ProductTarget = {
  name: "Samsung Galaxy S24 128GB Zwart",
  brand: "Samsung",
  model: "SM-S921B",
  ean: EAN,
  condition: "NEW",
};

const offer = (o: Partial<DiscoveredOffer>): DiscoveredOffer => ({
  title: "Samsung Galaxy S24 128GB Zwart",
  url: "https://www.shop.be/p/1",
  currency: "EUR",
  country: "BE",
  provider: "test",
  sourceType: "JSON_LD",
  sourceUrl: "https://www.shop.be/p/1",
  extractedAt: "2026-12-18T07:00:00.000Z",
  ...o,
});

describe("EAN/GTIN matching", () => {
  it("matches identical GTINs and treats UPC-A and EAN-13 forms as equal", () => {
    expect(compareGtin(EAN, EAN)).toBe("MATCH");
    expect(compareGtin("012345678905", "0012345678905")).toBe("MATCH");
    expect(compareGtin(EAN, OTHER_EAN)).toBe("CONFLICT");
  });

  it("ignores invalid identifiers instead of calling them conflicts", () => {
    expect(compareGtin(EAN, "8712345678900")).toBe("UNKNOWN"); // bad check digit
    expect(compareGtin(EAN, undefined)).toBe("UNKNOWN");
  });
});

describe("model matching", () => {
  it("recognises exact model codes regardless of punctuation", () => {
    expect(compareModel(["SM-S921B"], { model: "sm s921b", title: "x" })).toBe("EXACT");
  });
  it("finds the model as a whole code in the title", () => {
    expect(compareModel(["WH-1000XM5"], { title: "Sony WH-1000XM5 zwart" })).toBe("IN_TITLE");
    expect(compareModel(["WH-1000XM5"], { title: "Sony WH-1000XM50 zwart" })).toBe("UNKNOWN");
  });
  it("flags a different model code as a conflict", () => {
    expect(compareModel(["WH-1000XM5"], { mpn: "WH-1000XM4", title: "Sony" })).toBe("CONFLICT");
  });
});

describe("variant detection", () => {
  it("extracts capacities, sizes, volumes, pack sizes, colours and tiers in four languages", () => {
    const a = extractVariantAttributes('Apple iPhone 15 Pro 1 To noir, 6,1"');
    expect(a.capacitiesGb).toEqual([1024]);
    expect(a.colours).toEqual(["black"]);
    expect(a.tiers).toEqual(["pro"]);
    expect(extractVariantAttributes("Koffiebonen 1 kg").weightsG).toEqual([1000]);
    expect(extractVariantAttributes("Galaxy A55 5G").weightsG).toEqual([]);
    expect(extractVariantAttributes("Shampoo 500 ml 3-pack").packQuantity).toBe(3);
    expect(extractVariantAttributes("Lot de 2 piles").packQuantity).toBe(2);
    expect(extractVariantAttributes("LG OLED 65 inch").inches).toEqual([65]);
  });

  it("reports conflicts for different capacity, size, colour, tier and pack", () => {
    const t = extractVariantAttributes("Galaxy S24 128GB Zwart");
    expect(
      detectVariantConflicts(t, extractVariantAttributes("Galaxy S24 256GB Zwart")).conflicts,
    ).toHaveLength(1);
    expect(
      detectVariantConflicts(t, extractVariantAttributes("Galaxy S24 128GB Wit")).conflicts[0],
    ).toMatch(/kleur/);
    expect(
      detectVariantConflicts(t, extractVariantAttributes("Galaxy S24 Ultra 128GB Zwart"))
        .conflicts[0],
    ).toMatch(/uitvoering/);
    expect(
      detectVariantConflicts(t, extractVariantAttributes("Galaxy S24 128GB noir")).conflicts,
    ).toEqual([]);
    expect(
      detectVariantConflicts(t, extractVariantAttributes("2x Galaxy S24 128GB")).conflicts[0],
    ).toMatch(/verpakkingsaantal/);
  });

  it("detects accessories and non-new conditions", () => {
    expect(looksLikeAccessory("Hoesje geschikt voor Galaxy S24", "Samsung Galaxy S24")).toBe(true);
    expect(looksLikeAccessory("Coque pour Galaxy S24", "Samsung Galaxy S24")).toBe(true);
    expect(looksLikeAccessory("Samsung Galaxy S24 pour professionnels", "Samsung Galaxy S24")).toBe(
      false,
    );
    expect(looksLikeAccessory("Hoes voor laptop 15 inch", "Hoes voor laptop 15 inch")).toBe(false);
    expect(looksLikeAccessory("Schutzhülle passend für Galaxy S24", "Galaxy S24")).toBe(true);
    expect(detectConditionInText("iPhone 13 (Refurbished)")).toBe("REFURBISHED");
    expect(detectConditionInText("iPhone 13 reconditionné")).toBe("REFURBISHED");
    expect(detectConditionInText("iPhone 13 gebraucht")).toBe("USED");
    expect(detectConditionInText("iPhone 13 nieuw")).toBeUndefined();
  });
});

describe("confidence scoring", () => {
  it("scores an exact EAN 100 and accepts it", () => {
    const m = evaluateMatch(target, offer({ ean: EAN }));
    expect(m).toMatchObject({ score: 100, basis: "EXACT_GTIN", accepted: true });
  });

  it("scores an exact model 95 and brand + model in title 85", () => {
    expect(evaluateMatch(target, offer({ model: "SM-S921B" })).score).toBe(95);
    expect(
      evaluateMatch(target, offer({ title: "Samsung Galaxy S24 SM-S921B 128GB zwart" })).score,
    ).toBe(85);
  });

  it("scores name + attributes 70 and rejects name-only matches (40)", () => {
    expect(evaluateMatch(target, offer({})).score).toBe(70);
    const weak = evaluateMatch(target, offer({ title: "Samsung Galaxy telefoon" }));
    expect(weak.accepted).toBe(false);
  });

  it("always rejects conflicting EANs, even with a perfect title", () => {
    const m = evaluateMatch(target, offer({ ean: OTHER_EAN }));
    expect(m.accepted).toBe(false);
    expect(m.rejectionReason).toBe("Tegenstrijdige EAN/GTIN");
  });

  it("rejects an EAN in the title that belongs to another product", () => {
    expect(
      evaluateMatch(target, offer({ title: `Galaxy S24 128GB EAN ${OTHER_EAN}` })).accepted,
    ).toBe(false);
  });

  it.each([
    ["Samsung Galaxy S24 256GB Zwart", /Andere productvariant/],
    ["Samsung Galaxy S24+ Plus 128GB Zwart", /Andere productvariant/],
    ["Samsung Galaxy S24 128GB Zwart (refurbished)", /Andere staat/],
    ["Beschermhoes geschikt voor Samsung Galaxy S24 128GB Zwart", /Accessoire/],
  ])("rejects wrong variant %s even with the right EAN", (title, reason) => {
    const m = evaluateMatch(target, offer({ title, ean: EAN }));
    expect(m.accepted).toBe(false);
    expect(m.rejectionReason).toMatch(reason);
  });

  it("rejects a different condition stated by the source", () => {
    expect(evaluateMatch(target, offer({ ean: EAN, condition: "USED" })).accepted).toBe(false);
    expect(
      evaluateMatch(
        { ...target, condition: "REFURBISHED" },
        offer({ ean: EAN, condition: "REFURBISHED" }),
      ).accepted,
    ).toBe(true);
  });
});
