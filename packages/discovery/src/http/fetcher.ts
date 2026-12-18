import { lookup } from "node:dns/promises";
import type { DomainPolicy } from "../safety/domain-policy.js";
import {
  AccessDeniedError,
  detectAccessBarrier,
  isPrivateAddress,
} from "../safety/domain-policy.js";
import type { DomainRateLimiter } from "../safety/rate-limiter.js";
import { RobotsPolicy } from "../safety/robots-policy.js";
import { parseHttpUrl, registrableDomain } from "../util/url.js";

export class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
  ) {
    super(`HTTP ${status} for ${url}`);
    this.name = "HttpStatusError";
  }
}

export interface FetchedPage {
  url: string;
  status: number;
  contentType: string;
  body: string;
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;
export type HostResolver = (hostname: string) => Promise<string[]>;

export interface PoliteFetcherOptions {
  /** Identifying User-Agent, e.g. "PriceWatchBot/0.1 (+https://example.be/bot)". */
  userAgent: string;
  /** robots.txt product token, e.g. "PriceWatchBot". */
  robotsToken: string;
  timeoutMs: number;
  maxBytes: number;
  maxRedirects?: number;
  domainPolicy: DomainPolicy;
  rateLimiter: DomainRateLimiter;
  fetchImpl?: FetchLike;
  resolveHost?: HostResolver;
  robotsCacheTtlMs?: number;
}

const defaultResolver: HostResolver = async (hostname) =>
  (await lookup(hostname, { all: true, verbatim: true })).map((r) => r.address);

/**
 * The only way discovery code fetches third-party pages. Every request (including each
 * redirect hop) passes the domain policy, a DNS check against private addresses, the
 * site's robots.txt and the per-domain rate limit; responses are size- and time-limited.
 * CAPTCHA/login pages and 401/403/429 responses stop the request: nothing is bypassed.
 */
export class PoliteFetcher {
  private readonly fetchImpl: FetchLike;
  private readonly resolveHost: HostResolver;
  readonly robots: RobotsPolicy;

  constructor(private readonly options: PoliteFetcherOptions) {
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.resolveHost = options.resolveHost ?? defaultResolver;
    this.robots = new RobotsPolicy({
      userAgentToken: options.robotsToken,
      cacheTtlMs: options.robotsCacheTtlMs,
      fetchRobots: (robotsUrl) => this.fetchRobots(robotsUrl),
    });
  }

  /** Throws when the URL may not be fetched (policy, unsafe host or robots.txt). */
  async assertFetchable(url: URL): Promise<void> {
    this.options.domainPolicy.assertAllowed(url);
    await this.assertPublicHost(url.hostname);
    if (!(await this.robots.isAllowed(url))) {
      throw new AccessDeniedError(`Disallowed by robots.txt: ${url.href}`, "ROBOTS");
    }
  }

  async fetchPage(
    input: string,
    opts: { signal?: AbortSignal; accept?: string; maxBytes?: number } = {},
  ): Promise<FetchedPage> {
    const first = parseHttpUrl(input);
    if (!first) throw new AccessDeniedError(`Invalid URL: ${input}`, "UNSAFE_URL");
    let current: URL = first;
    const maxRedirects = this.options.maxRedirects ?? 5;

    for (let hop = 0; hop <= maxRedirects; hop++) {
      await this.assertFetchable(current);
      const rules = await this.robots.rulesFor(current);
      await this.options.rateLimiter.acquire(
        registrableDomain(current.hostname),
        rules.crawlDelayMs,
        opts.signal,
      );

      const res = await this.fetchImpl(current.href, {
        method: "GET",
        redirect: "manual",
        headers: {
          "user-agent": this.options.userAgent,
          accept: opts.accept ?? "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
          "accept-language": "nl-BE,nl;q=0.9,fr-BE;q=0.8,fr;q=0.7,de;q=0.6,en;q=0.5",
        },
        signal: this.timeoutSignal(opts.signal),
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        await res.body?.cancel();
        const next: URL | null = location ? parseHttpUrl(location, current.href) : null;
        if (!next) throw new HttpStatusError(res.status, current.href);
        current = next;
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        await res.body?.cancel();
        throw new AccessDeniedError(
          `Access denied (HTTP ${res.status}) for ${current.href}`,
          "HTTP_STATUS",
        );
      }
      if (res.status < 200 || res.status >= 300) {
        await res.body?.cancel();
        throw new HttpStatusError(res.status, current.href);
      }
      const contentType = res.headers.get("content-type") ?? "";
      const body = await readLimited(res, opts.maxBytes ?? this.options.maxBytes);
      if (/html/i.test(contentType) || /^\s*</.test(body.slice(0, 100))) {
        const barrier = detectAccessBarrier(body);
        if (barrier)
          throw new AccessDeniedError(`${barrier} page at ${current.href}; skipped`, barrier);
      }
      return { url: current.href, status: res.status, contentType, body };
    }
    throw new HttpStatusError(310, input);
  }

  private timeoutSignal(signal?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(this.options.timeoutMs);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  }

  private async assertPublicHost(hostname: string): Promise<void> {
    let addresses: string[];
    try {
      addresses = await this.resolveHost(hostname);
    } catch {
      throw new AccessDeniedError(`Host could not be resolved: ${hostname}`, "UNSAFE_URL");
    }
    if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
      throw new AccessDeniedError(
        `Host resolves to a non-public address: ${hostname}`,
        "UNSAFE_URL",
      );
    }
  }

  private async fetchRobots(robotsUrl: string): Promise<{ status: number; body: string }> {
    let url = new URL(robotsUrl);
    // Redirects are followed manually (RFC 9309: at least five hops) so every hop is checked.
    for (let hop = 0; hop < 5; hop++) {
      this.options.domainPolicy.assertAllowed(url);
      await this.assertPublicHost(url.hostname);
      await this.options.rateLimiter.acquire(registrableDomain(url.hostname));
      const res = await this.fetchImpl(url.href, {
        method: "GET",
        redirect: "manual",
        headers: { "user-agent": this.options.userAgent, accept: "text/plain,*/*;q=0.5" },
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
      if (res.status >= 300 && res.status < 400) {
        const next = parseHttpUrl(res.headers.get("location") ?? "", url.href);
        await res.body?.cancel();
        if (!next) return { status: 404, body: "" };
        url = next;
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        return { status: res.status, body: "" };
      }
      return { status: res.status, body: await readLimited(res, 512 * 1024) };
    }
    return { status: 404, body: "" };
  }
}

/** Read a response body as text, failing when it exceeds `maxBytes`. */
export async function readLimited(res: Response, maxBytes: number): Promise<string> {
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > maxBytes) {
    await res.body?.cancel();
    throw new Error(`Response too large (${declared} bytes)`);
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`Response too large (> ${maxBytes} bytes)`);
    }
    chunks.push(value);
  }
  return new TextDecoder("utf-8").decode(Buffer.concat(chunks));
}
