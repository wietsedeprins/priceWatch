import { describe, expect, it } from "vitest";
import {
  BraveSearchBackend,
  createDiscovery,
  discoveryEnvSchema,
  DiscoveryService,
  MockDiscoveryProvider,
  PlaywrightRenderer,
  InMemoryDomainRateLimiter,
  type DiscoveryProvider,
  type FetchLike,
  type ProductTarget,
  type PwBrowser,
} from "../src/index.js";

const EAN = "8712345678906";
const target: ProductTarget = {
  name: "Sony WH-1000XM5",
  brand: "Sony",
  model: "WH-1000XM5",
  ean: EAN,
  condition: "NEW",
};
const fixedNow = () => new Date("2026-12-18T06:00:00.000Z");

describe("discovery with the mock provider", () => {
  const service = new DiscoveryService({
    providers: [new MockDiscoveryProvider({ now: fixedNow })],
    providerTimeoutMs: 1000,
    now: fixedNow,
  });

  it("searches BE (nl + fr), NL, DE and FR", async () => {
    const mock = new MockDiscoveryProvider({ now: fixedNow });
    const s = new DiscoveryService({ providers: [mock], providerTimeoutMs: 1000 });
    const report = await s.discover({ target, countries: ["BE", "NL", "DE", "FR"] });
    // Countries run in parallel; per country the languages run in order.
    expect(mock.calls.map((q) => `${q.country}/${q.language}`).sort()).toEqual([
      "BE/fr",
      "BE/nl",
      "DE/de",
      "FR/fr",
      "NL/nl",
    ]);
    expect(report.status).toBe("COMPLETED");
    expect(report.runs.map((r) => r.country)).toEqual(["BE", "NL", "DE", "FR"]);
  });

  it("accepts the right product and rejects wrong variants, accessories, conditions, excl. VAT and no-delivery", async () => {
    const report = await service.discover({ target, countries: ["BE", "DE", "FR"] });
    const reasons = report.runs.flatMap((r) =>
      r.results.filter((x) => !x.accepted).map((x) => x.rejectionReason),
    );
    expect(reasons).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Andere productvariant \(verpakkingsaantal/),
        "Accessoire, niet het product zelf",
        expect.stringMatching(/Andere staat \(REFURBISHED/),
        "Prijs exclusief btw",
        "Levert niet in België",
      ]),
    );
    // Accepted: 2 shops per country (BE fr duplicates removed), all with EAN 100.
    expect(report.offers).toHaveLength(6);
    expect(report.offers.every((o) => o.match?.score === 100 && o.verified)).toBe(true);
  });

  it("keeps unknown shipping UNKNOWN (null) with an incomplete total", async () => {
    const report = await service.discover({ target, countries: ["NL"] });
    const unknown = report.offers.find((o) => o.url.includes("megastore"))!;
    expect(unknown.price).toEqual({
      productPrice: "189.99",
      shippingCost: null,
      extraCosts: "0.00",
      totalPrice: "189.99",
      complete: false,
    });
    expect(unknown.notes).toContain("Verzendkosten naar België onbekend");
    const known = report.offers.find((o) => o.url.includes("bestshop"))!;
    expect(known.price).toMatchObject({
      shippingCost: "4.99",
      totalPrice: "204.98",
      complete: true,
    });
    expect(known.offer).toMatchObject({
      provider: "mock",
      sourceType: "JSON_LD",
      extractedAt: "2026-12-18T06:00:00.000Z",
    });
  });

  it("deduplicates the same offer found by both BE languages", async () => {
    const report = await service.discover({ target, countries: ["BE"] });
    const run = report.runs[0]!;
    expect(run.queries).toEqual([EAN, EAN]);
    expect(new Set(run.results.map((r) => r.url)).size).toBe(run.results.length);
  });

  it("reports provider failures per country (PARTIAL) and total failure (FAILED)", async () => {
    const failing = new DiscoveryService({
      providers: [new MockDiscoveryProvider({ failCountries: ["DE"] })],
      providerTimeoutMs: 1000,
    });
    const partial = await failing.discover({ target, countries: ["BE", "DE"] });
    expect(partial.status).toBe("PARTIAL");
    expect(partial.runs.find((r) => r.country === "DE")).toMatchObject({
      status: "FAILED",
      error: expect.stringMatching(/outage/),
    });
    expect(partial.offers.length).toBeGreaterThan(0);
    const failed = await failing.discover({ target, countries: ["DE"] });
    expect(failed.status).toBe("FAILED");
    expect(failed.offers).toEqual([]);
  });

  it("aborts slow providers after the time budget", async () => {
    const slow = new DiscoveryService({
      providers: [new MockDiscoveryProvider({ delayMs: 5000 })],
      providerTimeoutMs: 50,
    });
    const started = Date.now();
    const report = await slow.discover({ target, countries: ["NL"] });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(report.runs[0]).toMatchObject({ status: "FAILED", error: "nl: time-out na 50 ms" });
  });

  it("also times out providers that ignore the abort signal", async () => {
    const stuck: DiscoveryProvider = {
      name: "stuck",
      sourceType: "SEARCH_API",
      priority: 1,
      search: () => new Promise(() => {}),
    };
    const report = await new DiscoveryService({
      providers: [stuck],
      providerTimeoutMs: 30,
    }).discover({ target, countries: ["FR"] });
    expect(report.status).toBe("FAILED");
  });
});

describe("offer evaluation", () => {
  const service = new DiscoveryService({
    providers: [],
    providerTimeoutMs: 1000,
    shippingProfiles: { "shop.be": { cost: "5.95", freeFrom: "50.00" } },
  });
  const base = {
    title: "Sony WH-1000XM5",
    url: "https://www.shop.be/p/1",
    currency: "EUR",
    country: "BE" as const,
    ean: EAN,
    provider: "t",
    sourceType: "JSON_LD" as const,
    sourceUrl: "https://www.shop.be/p/1",
    extractedAt: "2026-12-18T06:00:00Z",
  };

  it("never invents a missing price or currency", () => {
    expect(service.evaluate(target, { ...base }, "BE").rejectionReason).toBe(
      "Geen geldige prijs gevonden",
    );
    expect(
      service.evaluate(target, { ...base, productPrice: "10", currency: "UNKNOWN" }, "BE")
        .rejectionReason,
    ).toMatch(/Valuta onbekend/);
    expect(
      service.evaluate(target, { ...base, productPrice: "10", currency: "USD" }, "BE")
        .rejectionReason,
    ).toMatch(/USD/);
  });

  it("applies the configured retailer shipping profile and extra costs", () => {
    const r = service.evaluate(
      target,
      { ...base, productPrice: "329.00", extraCosts: "0.50" },
      "BE",
    );
    expect(r.price).toMatchObject({ shippingCost: "0.00", totalPrice: "329.50", complete: true });
  });

  it("marks matches below the verification score as not verified", () => {
    const r = service.evaluate(
      { name: "Sony WH-1000XM5 koptelefoon", brand: "Sony", condition: "NEW" },
      {
        ...base,
        ean: undefined as unknown as string,
        title: "Sony WH-1000XM5 koptelefoon zwart",
        productPrice: "300",
      },
      "BE",
    );
    expect(r.accepted).toBe(true);
    expect(r.verified).toBe(false);
    expect(r.notes).toContain("Match vereist extra controle");
  });

  it("uses the retailer's country, not the searched country", () => {
    const r = service.evaluate(
      target,
      { ...base, url: "https://www.winkel.nl/p/1", productPrice: "300" },
      "BE",
    );
    expect(r.offer.country).toBe("NL");
    expect(r.notes).toContain("Levering naar België niet bevestigd");
  });
});

const productPage = (name: string, price: string, ean = EAN) =>
  `<html><head><script type="application/ld+json">${JSON.stringify({
    "@type": "Product",
    name,
    gtin13: ean,
    offers: { "@type": "Offer", price, priceCurrency: "EUR", availability: "InStock" },
  })}</script></head></html>`;

describe("Search API -> product page pipeline (fake web, no paid API)", () => {
  function setup() {
    const pages: Record<string, string> = {
      "https://www.goodshop.be/p/xm5": productPage("Sony WH-1000XM5 Zwart", "299,00"),
      "https://www.otherean.be/p/xm4": productPage("Sony WH-1000XM4", "199.00", "8712345678913"),
      "https://www.nojsonld.be/p/x": "<html>Prijs €10</html>",
    };
    const fetched: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      fetched.push(url);
      if (url.endsWith("/robots.txt")) {
        return url.includes("blockedbots")
          ? new Response("User-agent: *\nDisallow: /")
          : new Response("", { status: 404 });
      }
      if (url.startsWith("https://api.search.brave.com/")) {
        const q = new URL(url);
        expect(q.searchParams.get("country")).toBe("BE");
        return Response.json({
          web: {
            results: [
              {
                url: "https://www.goodshop.be/p/xm5?utm_source=brave",
                title: "Sony <strong>WH-1000XM5</strong>",
              },
              { url: "https://www.otherean.be/p/xm4", title: "XM4" },
              { url: "https://www.nojsonld.be/p/x", title: "no data" },
              { url: "https://www.blockedbots.be/p/x", title: "robots" },
            ],
          },
        });
      }
      const body = pages[url];
      return body
        ? new Response(body, { headers: { "content-type": "text/html" } })
        : new Response("", { status: 404 });
    };
    const env = discoveryEnvSchema.parse({
      SEARCH_PROVIDER: "brave",
      SEARCH_API_KEY: "test-key",
      DISCOVERY_DOMAIN_INTERVAL_MS: "1000",
    });
    env.DISCOVERY_DOMAIN_INTERVAL_MS = 0;
    const runtime = createDiscovery({ env, fetchImpl, resolveHost: async () => ["93.184.216.34"] });
    return { runtime, fetched };
  }

  it("finds offers via search results, reads JSON-LD, skips robots-blocked pages", async () => {
    const { runtime, fetched } = setup();
    const report = await runtime.service.discover({ target, countries: ["BE"] });
    expect(report.offers.map((o) => [o.url, o.price?.productPrice, o.offer.sourceType])).toEqual([
      ["https://www.goodshop.be/p/xm5", "299.00", "JSON_LD"],
    ]);
    const run = report.runs.find((r) => r.provider === "search-api:brave")!;
    expect(run.results.find((r) => r.url.includes("otherean"))?.rejectionReason).toBe(
      "Tegenstrijdige EAN/GTIN",
    );
    expect(run.warnings.some((w) => w.includes("blockedbots") && w.includes("ROBOTS"))).toBe(true);
    expect(fetched).not.toContain("https://www.blockedbots.be/p/x");
  });

  it("passes the API key only to the search API", async () => {
    const seen: [string, string | null][] = [];
    const backend = new BraveSearchBackend({
      apiKey: "secret-key",
      timeoutMs: 1000,
      fetchImpl: async (url, init) => {
        seen.push([url, new Headers(init.headers).get("x-subscription-token")]);
        return new Response("rate limited", { status: 429 });
      },
    });
    await expect(
      backend.search(
        { text: "x", country: "NL", language: "nl", count: 5 },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      status: 429,
    });
    expect(seen[0]![1]).toBe("secret-key");
    expect(() => new BraveSearchBackend({ apiKey: "", timeoutMs: 1 })).toThrow(/SEARCH_API_KEY/);
  });

  it("re-checks known offer URLs once per country with SEARCH_PROVIDER=none", async () => {
    const env = discoveryEnvSchema.parse({});
    env.DISCOVERY_DOMAIN_INTERVAL_MS = 0;
    const calls: string[] = [];
    const runtime = createDiscovery({
      env,
      resolveHost: async () => ["93.184.216.34"],
      fetchImpl: async (url) => {
        calls.push(url);
        if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
        return new Response(productPage("Sony WH-1000XM5", "289.00"), {
          headers: { "content-type": "text/html" },
        });
      },
    });
    expect(runtime.providers.map((p) => p.name)).toEqual(["jsonld"]);
    const report = await runtime.service.discover({
      target,
      countries: ["BE"],
      knownUrls: { BE: ["https://www.goodshop.be/p/xm5"] },
    });
    expect(calls.filter((c) => c === "https://www.goodshop.be/p/xm5")).toHaveLength(1);
    expect(report.offers[0]?.price?.productPrice).toBe("289.00");
  });
});

describe("Playwright renderer (fake browser)", () => {
  function fakeBrowser(html: string, finalUrl?: string) {
    const routed: { url: string; type: string; action: string }[] = [];
    const browser: PwBrowser = {
      newContext: async () => ({
        close: async () => {},
        newPage: async () => {
          let handler: ((route: never) => Promise<void>) | null = null;
          return {
            route: async (_p: string, h: (route: never) => Promise<void>) => {
              handler = h;
            },
            goto: async (url: string) => {
              for (const [u, type] of [
                [url, "document"],
                ["https://cdn.tracker.com/t.js", "script"],
                [`${new URL(url).origin}/img.png`, "image"],
                [`${new URL(url).origin}/api/price`, "xhr"],
              ] as const) {
                await handler!({
                  request: () => ({
                    url: () => u,
                    resourceType: () => type,
                    isNavigationRequest: () => type === "document",
                  }),
                  abort: async () => void routed.push({ url: u, type, action: "abort" }),
                  continue: async () => void routed.push({ url: u, type, action: "continue" }),
                } as never);
              }
              return { status: () => 200 };
            },
            waitForTimeout: async () => {},
            content: async () => html,
            url: () => finalUrl ?? "https://www.jsshop.be/p/1",
            close: async () => {},
          };
        },
      }),
      close: async () => {},
    };
    return { browser, routed };
  }

  const make = (browser: PwBrowser) =>
    new PlaywrightRenderer({
      userAgent: "PriceWatchBot/test",
      timeoutMs: 1000,
      rateLimiter: new InMemoryDomainRateLimiter({ defaultIntervalMs: 0 }),
      launchBrowser: async () => browser,
    });

  it("renders same-site documents and scripts only", async () => {
    const { browser, routed } = fakeBrowser(productPage("Sony WH-1000XM5", "300"));
    const out = await make(browser).render("https://www.jsshop.be/p/1");
    expect(out.html).toContain("Sony WH-1000XM5");
    expect(routed.filter((r) => r.action === "continue").map((r) => r.type)).toEqual([
      "document",
      "xhr",
    ]);
  });

  it("refuses CAPTCHA pages and cross-site redirects", async () => {
    await expect(
      make(
        fakeBrowser('<div class="h-captcha"></div><script src="hcaptcha.com"></script>').browser,
      ).render("https://www.jsshop.be/p/1"),
    ).rejects.toMatchObject({
      reason: "CAPTCHA",
    });
    await expect(
      make(fakeBrowser("<p></p>", "https://elsewhere.com/").browser).render(
        "https://www.jsshop.be/p/1",
      ),
    ).rejects.toMatchObject({
      reason: "POLICY",
    });
  });
});
