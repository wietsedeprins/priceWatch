import type { OfferCondition } from "../provider.interface.js";
import { CONDITION_TERMS, ENGLISH_ACCESSORY, VOCABULARY } from "../query/translations.js";
import { normalizeText, tokenize } from "../util/text.js";

/**
 * Product attributes that distinguish variants of the same product line. Two listings
 * with different values for any of these are different products, whatever the score.
 */
export interface VariantAttributes {
  /** Storage/memory capacities in GB ("256GB", "1 TB", "1To"). */
  capacitiesGb: number[];
  /** Screen/size in inches ("55 inch", '55"', "139 cm" for TVs is not converted). */
  inches: number[];
  /** Volume in ml ("500 ml", "1,5 l"). */
  volumesMl: number[];
  /** Weight in grams ("500 g", "1 kg"). */
  weightsG: number[];
  /** Pack quantity ("2-pack", "set van 3", "lot de 2", "2er-Pack", "2 stuks"). */
  packQuantity?: number;
  /** Canonical colour names. */
  colours: string[];
  /** Tier words that denote a different model (Pro, Max, Plus, Mini, Ultra, ...). */
  tiers: string[];
}

const COLOURS: Record<string, string[]> = {
  black: ["zwart", "noir", "schwarz", "black", "midnight"],
  white: ["wit", "blanc", "weiss", "white"],
  silver: ["zilver", "argent", "silber", "silver"],
  grey: ["grijs", "gris", "grau", "grey", "gray", "space grey", "space gray"],
  blue: ["blauw", "bleu", "blau", "blue"],
  red: ["rood", "rouge", "rot", "red"],
  green: ["groen", "vert", "grun", "green"],
  pink: ["roze", "rose", "rosa", "pink"],
  gold: ["goud", "gold"],
  yellow: ["geel", "jaune", "gelb", "yellow"],
  purple: ["paars", "violet", "lila", "purple"],
};

const TIERS = ["pro", "max", "plus", "mini", "ultra", "lite", "fe", "xl"];

export function extractVariantAttributes(text: string): VariantAttributes {
  const t = normalizeText(text);
  const num = (s: string) => Number(s.replace(",", "."));

  const capacitiesGb = new Set<number>();
  for (const m of t.matchAll(/(?<![\d.,])(\d+(?:[.,]\d+)?)\s*(gb|go|tb|to)\b/g)) {
    const unit = m[2]!;
    capacitiesGb.add(unit === "tb" || unit === "to" ? num(m[1]!) * 1024 : num(m[1]!));
  }
  const inches = new Set<number>();
  for (const m of t.matchAll(
    /(?<![\d.,])(\d{2,3}(?:[.,]\d)?)\s*(?:"|''|inch\b|inches\b|zoll\b|pouces?\b)/g,
  )) {
    inches.add(num(m[1]!));
  }
  const volumesMl = new Set<number>();
  for (const m of t.matchAll(/(?<![\d.,])(\d+(?:[.,]\d+)?)\s*(ml|cl|l|liter|litre)\b/g)) {
    const v = num(m[1]!);
    const unit = m[2]!;
    volumesMl.add(Math.round(unit === "ml" ? v : unit === "cl" ? v * 10 : v * 1000));
  }
  const weightsG = new Set<number>();
  for (const m of t.matchAll(/(?<![\d.,])(\d+(?:[.,]\d+)?)\s*(g|gr|gram|kg)\b/g)) {
    const v = num(m[1]!);
    const grams = Math.round(m[2] === "kg" ? v * 1000 : v);
    // "5G"/"4G" are network generations, not weights.
    if (m[2] === "kg" || grams >= 10) weightsG.add(grams);
  }

  let packQuantity: number | undefined;
  const packPatterns = [
    /\b(\d{1,3})\s*-?\s*(?:pack|pak|stuks|stuk|st\.|pieces|pcs|stuck|er-pack|er pack)\b/,
    /\b(?:set|pack|lot|verpakking|doos|box)\s+(?:van|de|of|mit|met)?\s*(\d{1,3})\b/,
    /\b(\d{1,3})\s*x\s+(?![\d])/,
  ];
  for (const p of packPatterns) {
    const m = t.match(p);
    if (m) {
      const q = Number(m[1]);
      if (q >= 1 && q <= 500) {
        packQuantity = q;
        break;
      }
    }
  }

  const tokens = new Set(tokenize(text));
  const colours = new Set<string>();
  for (const [canonical, words] of Object.entries(COLOURS)) {
    if (words.some((w) => (w.includes(" ") ? t.includes(w) : tokens.has(w))))
      colours.add(canonical);
  }
  const tiers = TIERS.filter((w) => tokens.has(w));

  const result: VariantAttributes = {
    capacitiesGb: [...capacitiesGb].sort((a, b) => a - b),
    inches: [...inches].sort((a, b) => a - b),
    volumesMl: [...volumesMl].sort((a, b) => a - b),
    weightsG: [...weightsG].sort((a, b) => a - b),
    colours: [...colours].sort(),
    tiers,
  };
  if (packQuantity !== undefined) result.packQuantity = packQuantity;
  return result;
}

export interface VariantCheck {
  conflicts: string[];
}

/**
 * Compare target and offer attributes. An attribute that the target specifies and the
 * offer contradicts is a conflict. Attributes only one side mentions are not conflicts,
 * except tier words (an offer titled "... Pro" is not the non-Pro target) and pack
 * quantities above one.
 */
export function detectVariantConflicts(
  target: VariantAttributes,
  offer: VariantAttributes,
): VariantCheck {
  const conflicts: string[] = [];
  const setConflict = (name: string, a: number[] | string[], b: number[] | string[]) => {
    if (
      a.length > 0 &&
      b.length > 0 &&
      !(a as (number | string)[]).some((x) => (b as (number | string)[]).includes(x))
    ) {
      conflicts.push(`${name}: ${a.join("/")} ≠ ${b.join("/")}`);
    }
  };
  setConflict("capaciteit (GB)", target.capacitiesGb, offer.capacitiesGb);
  // Several capacities on one side (e.g. "8GB RAM 256GB") must all be present on the other.
  if (
    target.capacitiesGb.length > 0 &&
    offer.capacitiesGb.length > 0 &&
    !target.capacitiesGb.every((c) => offer.capacitiesGb.includes(c)) &&
    !conflicts.some((c) => c.startsWith("capaciteit"))
  ) {
    conflicts.push(
      `capaciteit (GB): ${target.capacitiesGb.join("/")} ≠ ${offer.capacitiesGb.join("/")}`,
    );
  }
  setConflict("schermmaat (inch)", target.inches, offer.inches);
  setConflict("inhoud (ml)", target.volumesMl, offer.volumesMl);
  setConflict("gewicht (g)", target.weightsG, offer.weightsG);
  setConflict("kleur", target.colours, offer.colours);

  const tq = target.packQuantity ?? 1;
  const oq = offer.packQuantity ?? 1;
  if (tq !== oq) conflicts.push(`verpakkingsaantal: ${tq} ≠ ${oq}`);

  const extraTiers = offer.tiers.filter((x) => !target.tiers.includes(x));
  const missingTiers = target.tiers.filter((x) => !offer.tiers.includes(x));
  if (extraTiers.length > 0 || missingTiers.length > 0) {
    conflicts.push(
      `uitvoering: ${[...target.tiers].join(" ") || "standaard"} ≠ ${[...offer.tiers].join(" ") || "standaard"}`,
    );
  }
  return { conflicts };
}

/** Condition stated in a title; undefined when the title does not say. */
export function detectConditionInText(text: string): OfferCondition | undefined {
  const t = ` ${tokenize(text).join(" ")} `;
  const has = (term: string) => t.includes(` ${tokenize(term).join(" ")} `);
  if (CONDITION_TERMS.REFURBISHED.some(has)) return "REFURBISHED";
  if (CONDITION_TERMS.USED.some(has)) return "USED";
  return undefined;
}

/** Whether a title describes an accessory for the target rather than the target itself. */
export function looksLikeAccessory(offerTitle: string, targetName: string): boolean {
  const title = ` ${tokenize(offerTitle).join(" ")} `;
  const target = ` ${tokenize(targetName).join(" ")} `;
  const terms = [
    ...VOCABULARY.nl.accessory,
    ...VOCABULARY.fr.accessory,
    ...VOCABULARY.de.accessory,
    ...ENGLISH_ACCESSORY,
  ];
  return terms.some((term) => {
    const t = ` ${tokenize(term).join(" ")} `;
    return title.includes(t) && !target.includes(t);
  });
}
