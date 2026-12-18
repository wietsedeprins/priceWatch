import { normalizeMoney } from "@pricewatch/shared";
import {
  DEFAULT_MIN_VERIFIED_SCORE,
  evaluateMatch,
  type MatchEvaluation,
} from "./matching/confidence.js";
import { toGtin14 } from "./matching/ean-matcher.js";
import {
  resolveShipping,
  type ShippingInput,
  type ShippingProfile,
} from "./pricing/shipping-calculator.js";
import { computeTotalPrice, type TotalPrice } from "./pricing/total-price.js";
import type {
  DiscoveredOffer,
  DiscoveryProvider,
  ProductTarget,
  SearchCountry,
  SearchQuery,
  SourceType,
} from "./provider.interface.js";
import { buildQueries } from "./query/query-builder.js";
import { identifyRetailer, type RetailerIdentity } from "./retailer/retailer-identity.js";
import { errorMessage } from "./util/errors.js";
import { canonicalizeUrl } from "./util/url.js";

export type RunStatus = "COMPLETED" | "PARTIAL" | "FAILED";

export interface EvaluatedOffer {
  offer: DiscoveredOffer;
  /** Canonical product URL (dedup key and stored offer URL). */
  url: string;
  retailer?: RetailerIdentity;
  match?: MatchEvaluation;
  /** Kept as an offer of the product. */
  accepted: boolean;
  /**
   * Identity verified with enough confidence to be alert-eligible. Alerts additionally
   * require known shipping (`price.complete`), which the price engine checks.
   */
  verified: boolean;
  rejectionReason?: string;
  price?: TotalPrice;
  /** Remarks for the dashboard, e.g. "Verzendkosten naar België onbekend". */
  notes: string[];
}

export interface ProviderRun {
  provider: string;
  sourceType: SourceType;
  country: SearchCountry;
  queries: string[];
  status: RunStatus;
  error?: string;
  warnings: string[];
  startedAt: string;
  finishedAt: string;
  /** Every result the provider returned (accepted and rejected), after in-run deduplication. */
  results: EvaluatedOffer[];
}

export interface DiscoveryRequest {
  target: ProductTarget;
  countries: SearchCountry[];
  /** Known offer URLs per country, re-checked by page providers. */
  knownUrls?: Partial<Record<SearchCountry, string[]>>;
  signal?: AbortSignal;
}

export interface DiscoveryReport {
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  runs: ProviderRun[];
  /** Accepted offers, deduplicated across providers and countries. */
  offers: EvaluatedOffer[];
}

export interface DiscoveryServiceOptions {
  providers: DiscoveryProvider[];
  /** Time budget per provider per query. */
  providerTimeoutMs: number;
  minVerifiedScore?: number;
  /** Shipping conditions to Belgium per retailer domain (configured, not guessed). */
  shippingProfiles?: Record<string, ShippingProfile>;
  now?: () => Date;
  logger?: { warn(obj: object, msg: string): void; debug?(obj: object, msg: string): void };
}

/** Authority of a source when the same offer is found twice (lower wins). */
const SOURCE_RANK: Record<SourceType, number> = {
  PRODUCT_FEED: 0,
  RETAILER_API: 0,
  JSON_LD: 1,
  BROWSER: 2,
  SEARCH_API: 3,
};

/**
 * Runs all providers for a product in every requested country, evaluates each result
 * (identity, variants, price, VAT, shipping to Belgium) and deduplicates.
 * Database-free: persistence happens in the worker.
 */
export class DiscoveryService {
  private readonly providers: DiscoveryProvider[];

  constructor(private readonly options: DiscoveryServiceOptions) {
    this.providers = [...options.providers].sort((a, b) => a.priority - b.priority);
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  async discover(request: DiscoveryRequest): Promise<DiscoveryReport> {
    const startedAt = this.now().toISOString();
    const countries = [...new Set(request.countries)];
    const perCountry = await Promise.all(countries.map((c) => this.discoverCountry(request, c)));
    const runs = perCountry.flat();
    const offers = this.dedupeAcrossRuns(runs);
    const statuses = runs.map((r) => r.status);
    const status: RunStatus =
      runs.length === 0 || statuses.every((s) => s === "FAILED")
        ? "FAILED"
        : statuses.every((s) => s === "COMPLETED")
          ? "COMPLETED"
          : "PARTIAL";
    return { status, startedAt, finishedAt: this.now().toISOString(), runs, offers };
  }

  private async discoverCountry(
    request: DiscoveryRequest,
    country: SearchCountry,
  ): Promise<ProviderRun[]> {
    const queries = buildQueries(request.target, country, request.knownUrls?.[country] ?? []);
    const runs: ProviderRun[] = [];
    for (const provider of this.providers) {
      const applicable = queries.filter((q) => provider.supports?.(q) ?? true);
      if (applicable.length === 0) continue;
      const toRun = provider.perLanguage === false ? applicable.slice(0, 1) : applicable;
      runs.push(await this.runProvider(provider, toRun, request));
    }
    return runs;
  }

  private async runProvider(
    provider: DiscoveryProvider,
    queries: SearchQuery[],
    request: DiscoveryRequest,
  ): Promise<ProviderRun> {
    const startedAt = this.now().toISOString();
    const warnings: string[] = [];
    const errors: string[] = [];
    const raw: DiscoveredOffer[] = [];

    for (const query of queries) {
      if (request.signal?.aborted) {
        errors.push("afgebroken");
        break;
      }
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(new DOMException("Provider timeout", "TimeoutError")),
        this.options.providerTimeoutMs,
      );
      const signal = request.signal
        ? AbortSignal.any([request.signal, controller.signal])
        : controller.signal;
      try {
        const found = await raceAbort(
          provider.search(query, { signal, warn: (m) => warnings.push(m) }),
          signal,
        );
        raw.push(...found);
      } catch (err) {
        const message = controller.signal.aborted
          ? `time-out na ${this.options.providerTimeoutMs} ms`
          : errorMessage(err);
        errors.push(`${query.language}: ${message}`);
        this.options.logger?.warn(
          {
            provider: provider.name,
            country: query.country,
            language: query.language,
            err: message,
          },
          "Discovery provider failed",
        );
      } finally {
        clearTimeout(timer);
      }
    }

    const country = queries[0]!.country;
    const results = this.dedupeWithinRun(raw.map((o) => this.evaluate(request.target, o, country)));
    const status: RunStatus =
      errors.length === 0 ? "COMPLETED" : errors.length < queries.length ? "PARTIAL" : "FAILED";
    const run: ProviderRun = {
      provider: provider.name,
      sourceType: provider.sourceType,
      country,
      queries: queries.map((q) => q.text),
      status,
      warnings: warnings.slice(0, 50),
      startedAt,
      finishedAt: this.now().toISOString(),
      results,
    };
    if (errors.length > 0) run.error = errors.join("; ").slice(0, 1000);
    return run;
  }

  /** All checks for one offer. Anything that is not stated by the source stays unknown. */
  evaluate(
    target: ProductTarget,
    offer: DiscoveredOffer,
    searchedCountry: SearchCountry,
  ): EvaluatedOffer {
    const url = canonicalizeUrl(offer.url);
    const notes: string[] = [];
    const base: EvaluatedOffer = {
      offer,
      url: url ?? offer.url,
      accepted: false,
      verified: false,
      notes,
    };
    const reject = (reason: string): EvaluatedOffer => ({ ...base, rejectionReason: reason });
    if (!url) return reject("Ongeldige URL");

    const retailer = identifyRetailer(url, searchedCountry, offer.retailerName);
    base.retailer = retailer;
    // The offer's country is where the retailer is, not where we searched.
    base.offer = { ...offer, country: retailer.country };

    if (offer.currency !== "EUR")
      return reject(
        `Valuta ${offer.currency === "UNKNOWN" ? "onbekend" : offer.currency} niet ondersteund`,
      );
    const price = offer.productPrice !== undefined ? normalizeMoney(offer.productPrice) : null;
    if (!price || price === "0.00") return reject("Geen geldige prijs gevonden");
    if (offer.priceIncludesVat === false) return reject("Prijs exclusief btw");
    if (offer.deliversToBelgium === false) return reject("Levert niet in België");

    const match = evaluateMatch(target, offer);
    base.match = match;
    if (!match.accepted) return reject(match.rejectionReason ?? "Geen overeenkomst");

    const shippingInput: ShippingInput = { productPrice: price };
    const stated = offer.shippingCost !== undefined ? normalizeMoney(offer.shippingCost) : null;
    if (stated !== null) shippingInput.sourceShippingCost = stated;
    const freeFrom =
      offer.freeShippingThreshold !== undefined
        ? normalizeMoney(offer.freeShippingThreshold)
        : null;
    if (freeFrom !== null) shippingInput.sourceFreeShippingThreshold = freeFrom;
    const profile = this.options.shippingProfiles?.[retailer.domain];
    if (profile) shippingInput.profile = profile;
    const shipping = resolveShipping(shippingInput);
    const extra = offer.extraCosts !== undefined ? normalizeMoney(offer.extraCosts) : "0.00";
    if (extra === null) return reject("Ongeldige bijkomende kosten");
    const total = computeTotalPrice(price, shipping, extra);

    if (!total.complete) notes.push("Verzendkosten naar België onbekend");
    if (offer.inStock === false) notes.push("Niet op voorraad");
    if (offer.inStock === undefined) notes.push("Voorraad onbekend");
    if (offer.deliversToBelgium === undefined && retailer.country !== "BE")
      notes.push("Levering naar België niet bevestigd");

    const verified = match.score >= (this.options.minVerifiedScore ?? DEFAULT_MIN_VERIFIED_SCORE);
    if (!verified) notes.push("Match vereist extra controle");
    return { ...base, accepted: true, verified, price: total };
  }

  /** Same URL (or same retailer + GTIN/SKU) twice within one run: keep the first. */
  private dedupeWithinRun(results: EvaluatedOffer[]): EvaluatedOffer[] {
    const seen = new Set<string>();
    return results.filter((r) => {
      const keys = dedupeKeys(r);
      if (keys.some((k) => seen.has(k))) return false;
      keys.forEach((k) => seen.add(k));
      return true;
    });
  }

  /** Accepted offers over all runs; on duplicates the most authoritative, verified one wins. */
  private dedupeAcrossRuns(runs: ProviderRun[]): EvaluatedOffer[] {
    const accepted = runs.flatMap((r) => r.results.filter((x) => x.accepted));
    accepted.sort(
      (a, b) =>
        Number(b.verified) - Number(a.verified) ||
        SOURCE_RANK[a.offer.sourceType] - SOURCE_RANK[b.offer.sourceType] ||
        Number(b.price?.complete ?? false) - Number(a.price?.complete ?? false),
    );
    const seen = new Set<string>();
    return accepted.filter((r) => {
      const keys = dedupeKeys(r);
      if (keys.some((k) => seen.has(k))) return false;
      keys.forEach((k) => seen.add(k));
      return true;
    });
  }
}

function dedupeKeys(r: EvaluatedOffer): string[] {
  const keys = [`url:${r.url}|${r.offer.condition ?? ""}`];
  const domain = r.retailer?.domain;
  if (domain) {
    const gtin = toGtin14(r.offer.ean);
    if (gtin) keys.push(`gtin:${domain}|${gtin}|${r.offer.condition ?? ""}`);
    if (r.offer.sku) keys.push(`sku:${domain}|${r.offer.sku}`);
  }
  return keys;
}

/** Reject as soon as the signal aborts, even if the provider ignores the signal. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error("Aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}
