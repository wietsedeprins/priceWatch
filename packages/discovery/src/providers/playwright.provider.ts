import { createRequire } from "node:module";
import type { PageRenderer } from "../extract/page-extractor.js";
import type { DomainRateLimiter } from "../safety/rate-limiter.js";
import { detectAccessBarrier, AccessDeniedError } from "../safety/domain-policy.js";
import { registrableDomain } from "../util/url.js";

/** The small part of the Playwright API we use (keeps `playwright` an optional dependency). */
interface PwRoute {
  request(): { resourceType(): string; url(): string; isNavigationRequest(): boolean };
  abort(): Promise<void>;
  continue(): Promise<void>;
}
interface PwPage {
  route(pattern: string, handler: (route: PwRoute) => Promise<void>): Promise<void>;
  goto(
    url: string,
    opts: { timeout: number; waitUntil: "domcontentloaded" | "load" | "networkidle" },
  ): Promise<{ status(): number } | null>;
  waitForTimeout(ms: number): Promise<void>;
  content(): Promise<string>;
  url(): string;
  close(): Promise<void>;
}
interface PwContext {
  newPage(): Promise<PwPage>;
  close(): Promise<void>;
}
export interface PwBrowser {
  newContext(opts: {
    userAgent: string;
    locale: string;
    javaScriptEnabled: boolean;
    serviceWorkers: "block";
  }): Promise<PwContext>;
  close(): Promise<void>;
}

export interface PlaywrightRendererOptions {
  userAgent: string;
  timeoutMs: number;
  rateLimiter: DomainRateLimiter;
  /** Inject a browser (tests); by default Chromium is launched via the optional `playwright` package. */
  launchBrowser?: () => Promise<PwBrowser>;
  /** Extra time for client-side rendering after DOMContentLoaded. */
  settleMs?: number;
}

/**
 * Renders JavaScript-only product pages with headless Chromium. Only the main document
 * and scripts/XHR of the same site load (no images, fonts, media, third-party trackers);
 * CAPTCHA/login pages are detected and skipped, never solved.
 */
export class PlaywrightRenderer implements PageRenderer {
  private browser: Promise<PwBrowser> | null = null;

  constructor(private readonly options: PlaywrightRendererOptions) {}

  private getBrowser(): Promise<PwBrowser> {
    if (!this.browser) {
      this.browser = (this.options.launchBrowser ?? launchChromium)().catch((err: unknown) => {
        this.browser = null;
        throw err;
      });
    }
    return this.browser;
  }

  async render(url: string, signal?: AbortSignal): Promise<{ url: string; html: string }> {
    signal?.throwIfAborted();
    const site = registrableDomain(new URL(url).hostname);
    await this.options.rateLimiter.acquire(site, undefined, signal);
    const browser = await this.getBrowser();
    const context = await browser.newContext({
      userAgent: this.options.userAgent,
      locale: "nl-BE",
      javaScriptEnabled: true,
      serviceWorkers: "block",
    });
    const onAbort = () => void context.close().catch(() => undefined);
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const page = await context.newPage();
      await page.route("**/*", async (route) => {
        const req = route.request();
        const type = req.resourceType();
        let sameSite: boolean;
        try {
          sameSite = registrableDomain(new URL(req.url()).hostname) === site;
        } catch {
          sameSite = false;
        }
        if (["image", "media", "font", "stylesheet"].includes(type) || !sameSite)
          return route.abort();
        return route.continue();
      });
      const response = await page.goto(url, {
        timeout: this.options.timeoutMs,
        waitUntil: "domcontentloaded",
      });
      const status = response?.status() ?? 0;
      if (status === 401 || status === 403)
        throw new AccessDeniedError(`Access denied (HTTP ${status})`, "HTTP_STATUS");
      if (status >= 400) throw new Error(`HTTP ${status} for ${url}`);
      // Redirects are not routed individually: refuse pages that ended up on another site.
      if (registrableDomain(new URL(page.url()).hostname) !== site) {
        throw new AccessDeniedError(`Redirected to another site: ${page.url()}`, "POLICY");
      }
      if (this.options.settleMs) await page.waitForTimeout(this.options.settleMs);
      const html = await page.content();
      const barrier = detectAccessBarrier(html);
      if (barrier) throw new AccessDeniedError(`${barrier} page at ${url}; skipped`, barrier);
      return { url: page.url(), html };
    } finally {
      signal?.removeEventListener("abort", onAbort);
      await context.close().catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    const browser = this.browser;
    this.browser = null;
    if (browser) await (await browser.catch(() => null))?.close();
  }
}

async function launchChromium(): Promise<PwBrowser> {
  type PlaywrightModule = { chromium: { launch(opts: { headless: boolean }): Promise<PwBrowser> } };
  const moduleName = "playwright";
  let mod: PlaywrightModule;
  try {
    mod = (await import(moduleName)) as PlaywrightModule;
  } catch {
    try {
      // Also find a globally installed Playwright (NODE_PATH), which ESM imports ignore.
      mod = createRequire(import.meta.url)(moduleName) as PlaywrightModule;
    } catch {
      throw new Error("Playwright is not installed; browser rendering is unavailable");
    }
  }
  return mod.chromium.launch({ headless: true });
}
