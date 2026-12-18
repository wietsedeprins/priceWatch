import { z } from "zod";
import { DiscoveryService, type DiscoveryServiceOptions } from "./discovery.service.js";
import { PageExtractor, type PageRenderer } from "./extract/page-extractor.js";
import { PoliteFetcher, type FetchLike, type HostResolver } from "./http/fetcher.js";
import type { DiscoveryProvider } from "./provider.interface.js";
import { FeedProvider, type FeedConfig } from "./providers/feed.provider.js";
import { JsonLdProvider } from "./providers/jsonld.provider.js";
import { MockDiscoveryProvider } from "./providers/mock.provider.js";
import { PlaywrightRenderer } from "./providers/playwright.provider.js";
import { BraveSearchBackend, SearchApiProvider } from "./providers/search-api.provider.js";
import type { ShippingProfile } from "./pricing/shipping-calculator.js";
import { DomainPolicy } from "./safety/domain-policy.js";
import {
  InMemoryDomainRateLimiter,
  RedisDomainRateLimiter,
  type DomainRateLimiter,
  type RedisLike,
} from "./safety/rate-limiter.js";

const csv = z
  .string()
  .default("")
  .transform((s) =>
    s
      .split(",")
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean),
  );
const bool = z
  .enum(["true", "false", "1", "0", ""])
  .default("false")
  .transform((v) => v === "true" || v === "1");

/**
 * Discovery settings (environment variables). The system runs without any paid API:
 * SEARCH_PROVIDER=none still re-checks known offer pages and configured feeds.
 */
export const discoveryEnvSchema = z.object({
  SEARCH_PROVIDER: z.enum(["none", "mock", "brave"]).default("none"),
  SEARCH_API_KEY: z.string().default(""),
  DISCOVERY_USER_AGENT: z
    .string()
    .min(5)
    .default(
      "PriceWatchBot/0.1 (self-hosted price monitor; +https://github.com/wietsedeprins/priceWatch)",
    ),
  DISCOVERY_ROBOTS_TOKEN: z.string().min(3).default("PriceWatchBot"),
  DISCOVERY_DOMAIN_INTERVAL_MS: z.coerce.number().int().min(1000).max(600_000).default(5000),
  DISCOVERY_HTTP_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(15_000),
  DISCOVERY_PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(1000).max(1_800_000).default(180_000),
  DISCOVERY_MAX_PAGE_BYTES: z.coerce.number().int().min(10_000).max(50_000_000).default(3_000_000),
  DISCOVERY_MAX_RESULTS: z.coerce.number().int().min(1).max(20).default(8),
  DISCOVERY_MIN_VERIFIED_SCORE: z.coerce.number().int().min(70).max(100).default(85),
  DISCOVERY_BLOCKED_DOMAINS: csv,
  DISCOVERY_PLAYWRIGHT_ENABLED: bool,
  DISCOVERY_JS_DOMAINS: csv,
});
export type DiscoveryEnv = z.infer<typeof discoveryEnvSchema>;

export interface CreateDiscoveryOptions {
  env: DiscoveryEnv;
  /** Enabled feed sources (from `search_sources`). */
  feeds?: { name: string; config: FeedConfig }[];
  /** Shared Redis for the per-domain rate limit (several worker processes). */
  redis?: RedisLike;
  shippingProfiles?: Record<string, ShippingProfile>;
  logger?: DiscoveryServiceOptions["logger"];
  /** Test seams. */
  fetchImpl?: FetchLike;
  resolveHost?: HostResolver;
  renderer?: PageRenderer;
}

export interface DiscoveryRuntime {
  service: DiscoveryService;
  providers: DiscoveryProvider[];
  close(): Promise<void>;
}

export function createDiscovery(options: CreateDiscoveryOptions): DiscoveryRuntime {
  const { env } = options;
  const rateLimiter: DomainRateLimiter = options.redis
    ? new RedisDomainRateLimiter(options.redis, {
        defaultIntervalMs: env.DISCOVERY_DOMAIN_INTERVAL_MS,
        maxWaitMs: 120_000,
      })
    : new InMemoryDomainRateLimiter({
        defaultIntervalMs: env.DISCOVERY_DOMAIN_INTERVAL_MS,
        maxWaitMs: 120_000,
      });
  const fetcher = new PoliteFetcher({
    userAgent: env.DISCOVERY_USER_AGENT,
    robotsToken: env.DISCOVERY_ROBOTS_TOKEN,
    timeoutMs: env.DISCOVERY_HTTP_TIMEOUT_MS,
    maxBytes: env.DISCOVERY_MAX_PAGE_BYTES,
    domainPolicy: new DomainPolicy({ blockedDomains: env.DISCOVERY_BLOCKED_DOMAINS }),
    rateLimiter,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.resolveHost ? { resolveHost: options.resolveHost } : {}),
  });
  let playwright: PlaywrightRenderer | undefined;
  let renderer = options.renderer;
  if (!renderer && env.DISCOVERY_PLAYWRIGHT_ENABLED) {
    playwright = new PlaywrightRenderer({
      userAgent: env.DISCOVERY_USER_AGENT,
      timeoutMs: env.DISCOVERY_HTTP_TIMEOUT_MS * 2,
      rateLimiter,
      settleMs: 1500,
    });
    renderer = playwright;
  }
  const extractor = new PageExtractor({
    fetcher,
    ...(renderer ? { renderer } : {}),
    javascriptDomains: env.DISCOVERY_JS_DOMAINS,
  });

  const providers: DiscoveryProvider[] = [];
  if (env.SEARCH_PROVIDER === "mock") {
    providers.push(new MockDiscoveryProvider());
  } else if (env.SEARCH_PROVIDER === "brave") {
    providers.push(
      new SearchApiProvider({
        backend: new BraveSearchBackend({
          apiKey: env.SEARCH_API_KEY,
          timeoutMs: env.DISCOVERY_HTTP_TIMEOUT_MS,
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        }),
        extractor,
        maxResults: env.DISCOVERY_MAX_RESULTS,
      }),
    );
  }
  if (env.SEARCH_PROVIDER !== "mock") {
    for (const feed of options.feeds ?? [])
      providers.push(new FeedProvider(feed.name, feed.config, fetcher));
    providers.push(new JsonLdProvider(extractor));
  }

  const service = new DiscoveryService({
    providers,
    providerTimeoutMs: env.DISCOVERY_PROVIDER_TIMEOUT_MS,
    minVerifiedScore: env.DISCOVERY_MIN_VERIFIED_SCORE,
    ...(options.shippingProfiles ? { shippingProfiles: options.shippingProfiles } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
  });
  return {
    service,
    providers,
    close: async () => {
      await playwright?.close();
    },
  };
}
