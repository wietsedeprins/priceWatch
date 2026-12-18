import { describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  detectAccessBarrier,
  DomainPolicy,
  InMemoryDomainRateLimiter,
  isPathAllowed,
  isPrivateAddress,
  parseRobotsTxt,
  PoliteFetcher,
  RateLimitWaitExceededError,
  RobotsPolicy,
  type FetchLike,
} from "../src/index.js";

describe("robots.txt", () => {
  const txt = `
# comment
User-agent: *
Disallow: /checkout
Disallow: /*?sort=
Allow: /checkout/info$
Crawl-delay: 3

User-agent: BadBot
Disallow: /

User-agent: PriceWatchBot
User-agent: OtherBot
Disallow: /private
Allow: /private/products
`;

  it("uses the group for our token, longest match wins, Allow wins ties", () => {
    const ours = parseRobotsTxt(txt, "PriceWatchBot");
    expect(isPathAllowed(ours, "/private/x")).toBe(false);
    expect(isPathAllowed(ours, "/private/products/1")).toBe(true);
    expect(isPathAllowed(ours, "/checkout")).toBe(true); // the * group does not apply to us
  });

  it("falls back to * with wildcards, $ anchors and crawl-delay", () => {
    const rules = parseRobotsTxt(txt, "SomeBot");
    expect(isPathAllowed(rules, "/checkout/pay")).toBe(false);
    expect(isPathAllowed(rules, "/checkout/info")).toBe(true);
    expect(isPathAllowed(rules, "/checkout/info/more")).toBe(false);
    expect(isPathAllowed(rules, "/c/tv?sort=price")).toBe(false);
    expect(isPathAllowed(rules, "/c/tv")).toBe(true);
    expect(rules.crawlDelayMs).toBe(3000);
  });

  it("allows everything on 404 and nothing on 5xx or network errors", async () => {
    const make = (impl: () => Promise<{ status: number; body: string }>) =>
      new RobotsPolicy({ userAgentToken: "PriceWatchBot", fetchRobots: impl });
    const url = new URL("https://shop.be/p/1");
    expect(await make(async () => ({ status: 404, body: "" })).isAllowed(url)).toBe(true);
    expect(await make(async () => ({ status: 503, body: "" })).isAllowed(url)).toBe(false);
    expect(
      await make(async () => {
        throw new Error("ECONNRESET");
      }).isAllowed(url),
    ).toBe(false);
  });

  it("caches robots.txt per origin", async () => {
    let calls = 0;
    const policy = new RobotsPolicy({
      userAgentToken: "PriceWatchBot",
      fetchRobots: async () => {
        calls++;
        return { status: 200, body: "User-agent: *\nDisallow: /x" };
      },
    });
    await policy.isAllowed(new URL("https://shop.be/a"));
    await policy.isAllowed(new URL("https://shop.be/x"));
    expect(calls).toBe(1);
  });
});

describe("domain policy and access barriers", () => {
  const policy = new DomainPolicy({ blockedDomains: ["blocked.be"] });
  it.each([
    "ftp://shop.be/x",
    "https://user:pw@shop.be/",
    "https://127.0.0.1/",
    "https://[::1]/",
    "https://localhost/",
    "https://printer.local/",
    "https://shop.be:8080/",
    "https://www.blocked.be/p/1",
  ])("refuses %s", (url) => {
    expect(() => policy.assertAllowed(new URL(url))).toThrow(AccessDeniedError);
  });

  it("allows normal shop URLs", () => {
    expect(() => policy.assertAllowed(new URL("https://www.shop.be/p/1"))).not.toThrow();
  });

  it("recognises private addresses", () => {
    for (const a of [
      "10.0.0.1",
      "172.16.5.4",
      "192.168.1.1",
      "127.0.0.1",
      "169.254.169.254",
      "100.64.0.1",
      "::1",
      "fd00::1",
      "::ffff:10.0.0.1",
    ]) {
      expect(isPrivateAddress(a)).toBe(true);
    }
    for (const a of ["8.8.8.8", "2a00:1450:4001::1"]) expect(isPrivateAddress(a)).toBe(false);
  });

  it("detects CAPTCHA and login walls", () => {
    expect(detectAccessBarrier('<div class="g-recaptcha"></div>')).toBe("CAPTCHA");
    expect(detectAccessBarrier("<title>Are you a robot?</title>")).toBe("CAPTCHA");
    expect(detectAccessBarrier('<form><input type="password" name="pw"></form>')).toBe("LOGIN");
    expect(
      detectAccessBarrier(
        '<input type="password"><script type="application/ld+json">{"@type": "Product"}</script>',
      ),
    ).toBeNull();
  });
});

describe("per-domain rate limiter", () => {
  it("spaces requests to the same domain and not across domains", async () => {
    let now = 0;
    const waits: number[] = [];
    const limiter = new InMemoryDomainRateLimiter({
      defaultIntervalMs: 5000,
      now: () => now,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    await limiter.acquire("shop.be");
    await limiter.acquire("shop.be");
    await limiter.acquire("shop.be", 8000); // crawl-delay larger than the default
    await limiter.acquire("other.be");
    now = 20_000;
    await limiter.acquire("shop.be");
    expect(waits).toEqual([5000, 10_000]);
  });

  it("refuses waits beyond the maximum", async () => {
    const limiter = new InMemoryDomainRateLimiter({
      defaultIntervalMs: 60_000,
      maxWaitMs: 1000,
      now: () => 0,
      sleep: async () => {},
    });
    await limiter.acquire("shop.be");
    await expect(limiter.acquire("shop.be")).rejects.toThrow(RateLimitWaitExceededError);
  });
});

/** A fake web: URL -> response. Counts requests per URL. */
function fakeWeb(routes: Record<string, () => Response>) {
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    calls.push(input);
    init.signal?.throwIfAborted();
    const route = routes[input];
    return route ? route() : new Response("not found", { status: 404 });
  };
  return { calls, fetchImpl };
}

const html = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "content-type": "text/html", ...headers } });

function makeFetcher(fetchImpl: FetchLike, resolve: Record<string, string> = {}) {
  return new PoliteFetcher({
    userAgent: "PriceWatchBot/test",
    robotsToken: "PriceWatchBot",
    timeoutMs: 200,
    maxBytes: 1000,
    domainPolicy: new DomainPolicy(),
    rateLimiter: new InMemoryDomainRateLimiter({ defaultIntervalMs: 0 }),
    fetchImpl,
    resolveHost: async (host) => [resolve[host] ?? "93.184.216.34"],
  });
}

describe("polite fetcher", () => {
  it("fetches pages robots.txt allows and refuses disallowed ones", async () => {
    const web = fakeWeb({
      "https://shop.be/robots.txt": () => new Response("User-agent: *\nDisallow: /private"),
      "https://shop.be/p/1": () => html("<p>ok</p>"),
    });
    const fetcher = makeFetcher(web.fetchImpl);
    expect((await fetcher.fetchPage("https://shop.be/p/1")).body).toBe("<p>ok</p>");
    await expect(fetcher.fetchPage("https://shop.be/private/1")).rejects.toMatchObject({
      reason: "ROBOTS",
    });
    expect(web.calls).toEqual(["https://shop.be/robots.txt", "https://shop.be/p/1"]);
  });

  it("checks every redirect hop (no redirect to internal hosts)", async () => {
    const web = fakeWeb({
      "https://shop.be/go": () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://intranet.shop.be/admin" },
        }),
    });
    const fetcher = makeFetcher(web.fetchImpl, { "intranet.shop.be": "10.0.0.5" });
    await expect(fetcher.fetchPage("https://shop.be/go")).rejects.toMatchObject({
      reason: "UNSAFE_URL",
    });
    expect(web.calls).not.toContain("https://intranet.shop.be/admin");
  });

  it("stops on 403, CAPTCHA pages and oversized responses", async () => {
    const web = fakeWeb({
      "https://shop.be/forbidden": () => html("no", 403),
      "https://shop.be/captcha": () => html('<div class="cf-turnstile"></div>'),
      "https://shop.be/huge": () => html("x".repeat(5000)),
    });
    const fetcher = makeFetcher(web.fetchImpl);
    await expect(fetcher.fetchPage("https://shop.be/forbidden")).rejects.toMatchObject({
      reason: "HTTP_STATUS",
    });
    await expect(fetcher.fetchPage("https://shop.be/captcha")).rejects.toMatchObject({
      reason: "CAPTCHA",
    });
    await expect(fetcher.fetchPage("https://shop.be/huge")).rejects.toThrow(/too large/);
  });

  it("times out slow servers", async () => {
    const fetchImpl: FetchLike = (input, init) =>
      input.endsWith("robots.txt")
        ? Promise.resolve(new Response("", { status: 404 }))
        : new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
          });
    const fetcher = makeFetcher(fetchImpl);
    await expect(fetcher.fetchPage("https://slow.be/p")).rejects.toMatchObject({
      name: "TimeoutError",
    });
  });

  it("refuses hosts that resolve to private addresses (DNS rebinding of shop names)", async () => {
    const fetcher = makeFetcher(fakeWeb({}).fetchImpl, { "evil.be": "127.0.0.1" });
    await expect(fetcher.fetchPage("https://evil.be/p")).rejects.toMatchObject({
      reason: "UNSAFE_URL",
    });
  });
});
