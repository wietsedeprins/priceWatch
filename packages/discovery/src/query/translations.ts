import type { OfferCondition, SearchLanguage } from "../provider.interface.js";

/**
 * Vocabulary per search language. Used to build queries and to interpret retailer text
 * (stock, condition, shipping). Matching is done on normalised (lowercase, no diacritics) text.
 */
export interface LanguageVocabulary {
  /** Word appended to name queries to bias towards shop pages. */
  buy: string;
  condition: Record<OfferCondition, string>;
  inStock: string[];
  outOfStock: string[];
  freeShipping: string[];
  /** Words that indicate an accessory for the product rather than the product itself. */
  accessory: string[];
}

export const VOCABULARY: Record<SearchLanguage, LanguageVocabulary> = {
  nl: {
    buy: "kopen",
    condition: { NEW: "nieuw", USED: "tweedehands", REFURBISHED: "refurbished" },
    inStock: ["op voorraad", "direct leverbaar", "morgen in huis", "vandaag besteld"],
    outOfStock: ["uitverkocht", "niet op voorraad", "niet leverbaar", "tijdelijk uitverkocht"],
    freeShipping: ["gratis verzending", "gratis bezorging", "gratis levering"],
    accessory: [
      "hoesje",
      "hoes",
      "beschermhoes",
      "screenprotector",
      "oplader voor",
      "geschikt voor",
      "compatibel met",
      "reserveonderdeel",
      "vervangingsonderdeel",
    ],
  },
  fr: {
    buy: "acheter",
    condition: { NEW: "neuf", USED: "occasion", REFURBISHED: "reconditionne" },
    inStock: ["en stock", "disponible", "livre demain", "expedie sous"],
    outOfStock: ["rupture de stock", "epuise", "indisponible", "plus disponible"],
    freeShipping: ["livraison gratuite", "livraison offerte", "frais de port offerts"],
    accessory: [
      "coque",
      "etui",
      "housse",
      "protection d'ecran",
      "chargeur pour",
      "compatible avec",
      "piece detachee",
      "pour modele",
    ],
  },
  de: {
    buy: "kaufen",
    condition: { NEW: "neu", USED: "gebraucht", REFURBISHED: "generalueberholt" },
    inStock: ["auf lager", "sofort lieferbar", "lieferbar", "versandfertig"],
    outOfStock: ["ausverkauft", "nicht auf lager", "nicht lieferbar", "derzeit nicht verfugbar"],
    freeShipping: ["kostenloser versand", "versandkostenfrei", "gratis versand"],
    accessory: [
      "hulle",
      "schutzhulle",
      "displayschutz",
      "ladegerat fur",
      "passend fur",
      "kompatibel mit",
      "ersatzteil",
    ],
  },
};

/** English terms that retailers in all four countries use as well. */
export const ENGLISH_ACCESSORY = [
  "case for",
  "cover for",
  "screen protector",
  "compatible with",
  "replacement part",
  "spare part",
  "for model",
];

/** Terms that mark a non-new condition, in all supported languages (normalised). */
export const CONDITION_TERMS: Record<Exclude<OfferCondition, "NEW">, string[]> = {
  REFURBISHED: [
    "refurbished",
    "refurb",
    "reconditionne",
    "generalueberholt",
    "generaluberholt",
    "renewed",
    "gereviseerd",
    "als nieuw",
    "comme neuf",
    "wie neu",
  ],
  USED: [
    "tweedehands",
    "gebruikt",
    "occasion",
    "d'occasion",
    "gebraucht",
    "used",
    "pre-owned",
    "seconde main",
  ],
};
