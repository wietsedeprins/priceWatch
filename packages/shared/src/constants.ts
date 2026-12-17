export const SUPPORTED_COUNTRIES = ["BE", "NL", "DE", "FR"] as const;
export type SupportedCountry = (typeof SUPPORTED_COUNTRIES)[number];

export const DEFAULT_TIMEZONE = "Europe/Brussels";
export const DEFAULT_CURRENCY = "EUR";
export const DEFAULT_LOCALE = "nl-BE";
export const DEFAULT_PRODUCT_LIMIT = 25;
export const DEFAULT_DAILY_CHECK_CRON = "0 7 * * *";

export const QUEUE_NAMES = {
  priceCheck: "price-check",
  notifications: "notifications",
} as const;
export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];
