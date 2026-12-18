import {
  isValidGtin,
  normalizeGtin,
  paginationQuerySchema,
  percentageSchema,
  positiveMoneySchema,
  queryBoolean,
  SUPPORTED_COUNTRIES,
} from "@pricewatch/shared";
import { z } from "zod";

export const uuidParam = z.object({ id: z.uuid({ message: "Ongeldige id" }) });

export const countrySchema = z.enum(SUPPORTED_COUNTRIES);
export const countriesSchema = z
  .array(countrySchema)
  .min(1)
  .max(4)
  .transform((c) => [...new Set(c)]);
export const conditionSchema = z.enum(["NEW", "REFURBISHED", "USED"]);
export const frequencySchema = z.enum(["DAILY", "MANUAL"]);

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

export const eanSchema = z.string().transform(normalizeGtin).refine(isValidGtin, {
  message: "Ongeldige EAN/GTIN (8, 12, 13 of 14 cijfers met geldig controlecijfer)",
});

export const mpnSchema = z.string().trim().min(2).max(64);

const imageUrlSchema = z.url({ protocol: /^https?$/ }).max(2048);

// ---------------------------------------------------------------- products

export const createProductBody = z
  .object({
    name: z.string().trim().min(2).max(255),
    brand: optionalText(120),
    model: optionalText(120),
    description: optionalText(2000),
    category: optionalText(120),
    imageUrl: imageUrlSchema.nullable().optional(),
    ean: eanSchema.optional(),
    mpn: mpnSchema.optional(),
    condition: conditionSchema.optional(),
    countries: countriesSchema.optional(),
    frequency: frequencySchema.optional(),
    thresholdPrice: positiveMoneySchema.optional(),
  })
  .strict();
export type CreateProductInput = z.infer<typeof createProductBody>;

export const updateProductBody = z
  .object({
    name: z.string().trim().min(2).max(255).optional(),
    brand: optionalText(120),
    model: optionalText(120),
    description: optionalText(2000),
    category: optionalText(120),
    imageUrl: imageUrlSchema.nullable().optional(),
    condition: conditionSchema.optional(),
    active: z.boolean().optional(),
    countries: countriesSchema.optional(),
    frequency: frequencySchema.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "Geen wijzigingen opgegeven" });
export type UpdateProductInput = z.infer<typeof updateProductBody>;

/** Fields of the shared catalogue product (vs. per-user tracking settings). */
export const CATALOGUE_FIELDS = [
  "name",
  "brand",
  "model",
  "description",
  "category",
  "imageUrl",
  "condition",
] as const;

export const listProductsQuery = paginationQuerySchema.extend({
  active: queryBoolean.optional(),
  q: z.string().trim().min(1).max(100).optional(),
  country: countrySchema.optional(),
});

// ---------------------------------------------------------------- price rules

export const thresholdBody = z.discriminatedUnion("type", [
  z
    .object({
      type: z.enum(["BELOW_THRESHOLD", "EQUALS_THRESHOLD"]),
      thresholdPrice: positiveMoneySchema,
      enabled: z.boolean().default(true),
    })
    .strict(),
  z
    .object({
      type: z.literal("PERCENTAGE_DROP"),
      percentage: percentageSchema,
      enabled: z.boolean().default(true),
    })
    .strict(),
  z
    .object({
      type: z.enum(["NEW_LOWEST_PRICE", "NEW_OFFER"]),
      enabled: z.boolean().default(true),
    })
    .strict(),
]);

/** Shorthand used by MCP set_price_threshold: { thresholdPrice } means BELOW_THRESHOLD. */
export const thresholdRequest = z.preprocess((input) => {
  if (input && typeof input === "object" && !("type" in input) && "thresholdPrice" in input) {
    return { type: "BELOW_THRESHOLD", ...input };
  }
  return input;
}, thresholdBody);
export type ThresholdInput = z.infer<typeof thresholdBody>;

// ---------------------------------------------------------------- history / offers / alerts

export const historyQuery = paginationQuerySchema.extend({
  pageSize: z.coerce.number().int().min(1).max(500).default(100),
  country: countrySchema.optional(),
  offerId: z.uuid().optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});

export const checksQuery = paginationQuerySchema;

export const offersQuery = paginationQuerySchema.extend({
  country: countrySchema.optional(),
  inStock: queryBoolean.optional(),
  active: queryBoolean.default(true),
  condition: conditionSchema.optional(),
});

export const alertsQuery = paginationQuerySchema.extend({
  status: z.enum(["PENDING", "SENT", "PARTIAL", "FAILED", "RESOLVED"]).optional(),
  productId: z.uuid().optional(),
  /** true = not resolved yet (active alerts). */
  active: queryBoolean.optional(),
});

// ---------------------------------------------------------------- insights (Sprint 5)

export const priceSeriesQuery = z.object({
  days: z.coerce.number().int().min(1).max(365).default(90),
  country: countrySchema.optional(),
});
export const savingsQuery = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});
export const searchSourcesQuery = z.object({
  days: z.coerce.number().int().min(1).max(90).default(7),
});
export const searchStatusQuery = z.object({
  productId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export const updateSearchSourceBody = z.object({ enabled: z.boolean() }).strict();

// ---------------------------------------------------------------- settings

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const SUPPORTED_LOCALES = ["nl-BE", "fr-BE", "nl-NL", "de-DE", "fr-FR", "en-GB"] as const;

export const updateSettingsBody = z
  .object({
    timezone: z
      .string()
      .max(64)
      .refine(isValidTimeZone, { message: "Onbekende tijdzone" })
      .optional(),
    locale: z.enum(SUPPORTED_LOCALES).optional(),
    currency: z.literal("EUR").optional(),
    dailyCheckTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: "Formaat HH:MM" })
      .optional(),
    name: z.string().trim().min(1).max(120).optional(),
    dailyReport: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "Geen wijzigingen opgegeven" });

// ---------------------------------------------------------------- notifications

export const createChannelBody = z
  .object({
    type: z.literal("EMAIL"),
    destination: z
      .email({ message: "Ongeldig e-mailadres" })
      .max(254)
      .transform((e) => e.toLowerCase()),
    enabled: z.boolean().default(true),
  })
  .strict();

export const updateChannelBody = z.object({ enabled: z.boolean() }).strict();

export const testNotificationBody = z
  .object({ channelId: z.uuid().optional() })
  .strict()
  .default({});

export const notificationLogsQuery = paginationQuerySchema.extend({
  kind: z.enum(["PRICE_ALERT", "DAILY_REPORT", "SYSTEM_ERROR", "TEST"]).optional(),
  status: z.enum(["PENDING", "SENT", "FAILED"]).optional(),
  alertId: z.uuid().optional(),
});

export const unsubscribeBody = z.object({ endpoint: z.url().max(2000) }).strict();

// ---------------------------------------------------------------- auth

export const loginBody = z
  .object({
    email: z
      .email()
      .max(254)
      .transform((e) => e.toLowerCase()),
    password: z.string().min(1).max(256),
  })
  .strict();

export const createApiKeyBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    scopes: z
      .array(z.enum(["read", "write", "admin"]))
      .min(1)
      .default(["read", "write"]),
    expiresInDays: z.number().int().min(1).max(3650).optional(),
  })
  .strict();
