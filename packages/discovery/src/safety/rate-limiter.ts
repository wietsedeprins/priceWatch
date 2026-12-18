/**
 * Per-domain politeness: at most one request per domain per interval. `acquire` waits
 * for the next free slot (or rejects when the wait would exceed `maxWaitMs`).
 */
export interface DomainRateLimiter {
  acquire(domain: string, minIntervalMs?: number, signal?: AbortSignal): Promise<void>;
}

export class RateLimitWaitExceededError extends Error {
  constructor(domain: string) {
    super(`Rate limit wait too long for ${domain}`);
    this.name = "RateLimitWaitExceededError";
  }
}

export interface InMemoryRateLimiterOptions {
  defaultIntervalMs: number;
  maxWaitMs?: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error("Aborted"));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Single-process limiter: slots are reserved synchronously, so concurrent callers queue up. */
export class InMemoryDomainRateLimiter implements DomainRateLimiter {
  private readonly nextSlot = new Map<string, number>();
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(private readonly options: InMemoryRateLimiterOptions) {
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? abortableSleep;
  }

  async acquire(domain: string, minIntervalMs?: number, signal?: AbortSignal): Promise<void> {
    const interval = Math.max(minIntervalMs ?? 0, this.options.defaultIntervalMs);
    const now = this.now();
    const slot = Math.max(now, this.nextSlot.get(domain) ?? 0);
    const wait = slot - now;
    if (this.options.maxWaitMs !== undefined && wait > this.options.maxWaitMs) {
      throw new RateLimitWaitExceededError(domain);
    }
    this.nextSlot.set(domain, slot + interval);
    if (wait > 0) await this.sleep(wait, signal);
  }
}

/** Minimal Redis surface (ioredis compatible) for the shared limiter. */
export interface RedisLike {
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

/**
 * Limiter shared by all worker processes: an atomic Lua script reserves the next slot per
 * domain in Redis, so several workers together still respect the per-domain interval.
 */
export class RedisDomainRateLimiter implements DomainRateLimiter {
  private static readonly SCRIPT = `
local now = tonumber(ARGV[1])
local interval = tonumber(ARGV[2])
local nextSlot = tonumber(redis.call('GET', KEYS[1]) or '0')
local slot = math.max(now, nextSlot)
redis.call('SET', KEYS[1], slot + interval, 'PX', math.max(interval * 2, (slot - now) + interval + 1000))
return slot - now`;

  constructor(
    private readonly redis: RedisLike,
    private readonly options: { defaultIntervalMs: number; maxWaitMs?: number; keyPrefix?: string },
  ) {}

  async acquire(domain: string, minIntervalMs?: number, signal?: AbortSignal): Promise<void> {
    const interval = Math.max(minIntervalMs ?? 0, this.options.defaultIntervalMs);
    const key = `${this.options.keyPrefix ?? "pricewatch:domain-rate:"}${domain}`;
    const wait = Number(
      await this.redis.eval(RedisDomainRateLimiter.SCRIPT, 1, key, Date.now(), interval),
    );
    if (this.options.maxWaitMs !== undefined && wait > this.options.maxWaitMs) {
      // The slot is reserved but unused; it only delays the next caller by one interval.
      throw new RateLimitWaitExceededError(domain);
    }
    if (wait > 0) await abortableSleep(wait, signal);
  }
}
