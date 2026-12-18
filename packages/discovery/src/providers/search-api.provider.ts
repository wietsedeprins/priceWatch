import type { PageExtractor } from "../extract/page-extractor.js";
import type { FetchLike } from "../http/fetcher.js";
import { readLimited } from "../http/fetcher.js";
import type {
  DiscoveredOffer,
  DiscoveryProvider,
  ProviderContext,
  SearchQuery,
} from "../provider.interface.js";
import { errorMessage } from "../util/errors.js";
import { canonicalizeUrl, parseHttpUrl, registrableDomain } from "../util/url.js";
import { toDiscoveredOffer } from "./jsonld.provider.js";

export interface WebSearchResult {
  url: string;
  title: string;
  snippet?: string;
}

/** A web search API (paid or self-hosted). Swappable without touching the rest. */
export interface WebSearchBackend {
  name: string;
  search(
    q: {
      text: string;
      country: SearchQuery["country"];
      language: SearchQuery["language"];
      count: number;
    },
    signal: AbortSignal,
  ): Promise<WebSearchResult[]>;
}

export class SearchApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "SearchApiError";
  }
}

/**
 * Brave Search Web API (https://api.search.brave.com). Country and language are passed so
 * results come from the right market. The key is read from configuration, never hardcoded.
 */
export class BraveSearchBackend implements WebSearchBackend {
  readonly name = "brave";
  private readonly fetchImpl: FetchLike;

  constructor(
    private readonly options: {
      apiKey: string;
      endpoint?: string;
      timeoutMs: number;
      fetchImpl?: FetchLike;
    },
  ) {
    if (!options.apiKey)
      throw new Error("SEARCH_API_KEY is required for the brave search provider");
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  async search(
    q: {
      text: string;
      country: SearchQuery["country"];
      language: SearchQuery["language"];
      count: number;
    },
    signal: AbortSignal,
  ): Promise<WebSearchResult[]> {
    const url = new URL(this.options.endpoint ?? "https://api.search.brave.com/res/v1/web/search");
    url.searchParams.set("q", q.text);
    url.searchParams.set("country", q.country);
    url.searchParams.set("search_lang", q.language);
    url.searchParams.set("count", String(Math.min(q.count, 20)));
    url.searchParams.set("safesearch", "strict");
    const res = await this.fetchImpl(url.href, {
      method: "GET",
      headers: { accept: "application/json", "x-subscription-token": this.options.apiKey },
      signal: AbortSignal.any([signal, AbortSignal.timeout(this.options.timeoutMs)]),
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw new SearchApiError(`Search API returned HTTP ${res.status}`, res.status);
    }
    let json: unknown;
    try {
      json = JSON.parse(await readLimited(res, 2 * 1024 * 1024));
    } catch {
      throw new SearchApiError("Search API returned invalid JSON");
    }
    const results = (json as { web?: { results?: unknown } }).web?.results;
    if (!Array.isArray(results)) return [];
    return results.flatMap((r: unknown) => {
      const o = r as { url?: unknown; title?: unknown; description?: unknown };
      if (typeof o.url !== "string" || typeof o.title !== "string") return [];
      const item: WebSearchResult = { url: o.url, title: o.title.replace(/<[^>]+>/g, "") };
      if (typeof o.description === "string") item.snippet = o.description.replace(/<[^>]+>/g, "");
      return [item];
    });
  }
}

export interface SearchApiProviderOptions {
  backend: WebSearchBackend;
  extractor: PageExtractor;
  /** Result pages to inspect per query (each costs one page fetch). */
  maxResults?: number;
  /** Search the fallback query when the identifier query returns fewer results than this. */
  minResultsBeforeFallback?: number;
}

/**
 * Search API -> candidate product pages -> product data from the page itself (JSON-LD,
 * or the browser for JavaScript-only sites). Search snippets are never used as prices.
 */
export class SearchApiProvider implements DiscoveryProvider {
  readonly name: string;
  readonly sourceType = "SEARCH_API" as const;
  readonly priority = 10;

  constructor(private readonly options: SearchApiProviderOptions) {
    this.name = `search-api:${options.backend.name}`;
  }

  async search(query: SearchQuery, ctx: ProviderContext): Promise<DiscoveredOffer[]> {
    const max = this.options.maxResults ?? 8;
    const count = Math.min(20, max * 2);
    let results = await this.options.backend.search(
      { text: query.text, country: query.country, language: query.language, count },
      ctx.signal,
    );
    if (query.fallbackText && results.length < (this.options.minResultsBeforeFallback ?? 3)) {
      const more = await this.options.backend.search(
        { text: query.fallbackText, country: query.country, language: query.language, count },
        ctx.signal,
      );
      results = [...results, ...more];
    }

    // One page per URL, and at most two pages per site per query (politeness).
    const known = new Set((query.knownUrls ?? []).map((u) => canonicalizeUrl(u)));
    const perSite = new Map<string, number>();
    const candidates: string[] = [];
    for (const r of results) {
      const url = canonicalizeUrl(r.url);
      const parsed = url ? parseHttpUrl(url) : null;
      if (!url || !parsed || known.has(url) || candidates.includes(url)) continue;
      const site = registrableDomain(parsed.hostname);
      const n = perSite.get(site) ?? 0;
      if (n >= 2) continue;
      perSite.set(site, n + 1);
      candidates.push(url);
      if (candidates.length >= max) break;
    }

    const offers: DiscoveredOffer[] = [];
    for (const url of candidates) {
      ctx.signal.throwIfAborted();
      try {
        const page = await this.options.extractor.extract(url, ctx.signal);
        for (const p of page.products) {
          offers.push(
            toDiscoveredOffer(
              { ...p, url: page.finalUrl },
              {
                provider: this.name,
                sourceType: page.method,
                sourceUrl: page.finalUrl,
                country: query.country,
              },
            ),
          );
        }
      } catch (err) {
        if (ctx.signal.aborted) throw err;
        ctx.warn?.(`${url}: ${errorMessage(err)}`);
      }
    }
    return offers;
  }
}
