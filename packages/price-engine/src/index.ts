/**
 * @pricewatch/price-engine - database-free price evaluation (Sprint 3):
 * alert eligibility, exact percentage math, price statistics, rule evaluation and
 * deterministic dedupe keys. The worker loads/stores data; this package only decides.
 */
export * from "./eligibility.js";
export * from "./math.js";
export * from "./dedupe.js";
export * from "./evaluate.js";
