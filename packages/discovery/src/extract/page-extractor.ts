import type { PoliteFetcher } from "../http/fetcher.js";
import type { SourceType } from "../provider.interface.js";
import { registrableDomain } from "../util/url.js";
import { extractProductsFromHtml } from "./jsonld.js";
import type { ExtractedProduct } from "./types.js";

/** Renders a page that needs JavaScript (implemented with Playwright). */
export interface PageRenderer {
  render(url: string, signal?: AbortSignal): Promise<{ url: string; html: string }>;
}

export interface PageExtraction {
  finalUrl: string;
  method: Extract<SourceType, "JSON_LD" | "BROWSER">;
  products: ExtractedProduct[];
}

export interface PageExtractorOptions {
  fetcher: PoliteFetcher;
  renderer?: PageRenderer;
  /** Registrable domains whose product data only appears after JavaScript runs. */
  javascriptDomains?: string[];
}

/**
 * Reads product data from a product page: a plain HTTP fetch + JSON-LD first; the browser
 * only for domains configured as JavaScript-only (or when static HTML has no product data
 * and a renderer is configured). Both paths go through the same access checks.
 */
export class PageExtractor {
  private readonly jsDomains: Set<string>;

  constructor(private readonly options: PageExtractorOptions) {
    this.jsDomains = new Set((options.javascriptDomains ?? []).map((d) => d.toLowerCase()));
  }

  async extract(url: string, signal?: AbortSignal): Promise<PageExtraction> {
    const domain = registrableDomain(new URL(url).hostname);
    const { renderer } = this.options;
    if (renderer && this.jsDomains.has(domain)) {
      return this.render(url, signal);
    }
    const page = await this.options.fetcher.fetchPage(url, signal ? { signal } : {});
    const products = extractProductsFromHtml(page.body);
    if (products.length === 0 && renderer && this.jsDomains.size === 0) {
      // No explicit JS list: fall back to the browser only when static HTML had nothing.
      return this.render(page.url, signal);
    }
    return { finalUrl: page.url, method: "JSON_LD", products };
  }

  private async render(url: string, signal?: AbortSignal): Promise<PageExtraction> {
    await this.options.fetcher.assertFetchable(new URL(url));
    const rendered = await this.options.renderer!.render(url, signal);
    return {
      finalUrl: rendered.url,
      method: "BROWSER",
      products: extractProductsFromHtml(rendered.html),
    };
  }
}
