import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { PriceWatchApiError, type ApiClient } from "../services/api-client.js";

/** Remote MCP clients authenticate with their own scoped PriceWatch API key (pwk_...). */
const API_KEY_PATTERN = /^pwk_[A-Za-z0-9_-]{43}$/;

export interface Caller {
  userId: string;
  scopes: string[];
  /** SHA-256 of the key: used for caching, rate limiting and logs (never the key itself). */
  keyHash: string;
  api: ApiClient;
}

export class AuthError extends Error {
  constructor(
    public readonly status: 401 | 403 | 503,
    message: string,
  ) {
    super(message);
  }
}

export function bearerKey(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

export const hashKey = (key: string): string => createHash("sha256").update(key).digest("hex");

/**
 * Verifies API keys against the backend (GET /api/auth/me) and caches successful results
 * briefly. A revoked key stops working within `cacheMs`.
 */
export class Authenticator {
  private readonly cache = new Map<string, { caller: Caller; expires: number }>();

  constructor(
    private readonly api: ApiClient,
    private readonly cacheMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  async authenticate(req: IncomingMessage): Promise<Caller> {
    const key = bearerKey(req);
    if (!key || !API_KEY_PATTERN.test(key)) {
      throw new AuthError(401, "API-sleutel vereist (Authorization: Bearer pwk_...)");
    }
    const keyHash = hashKey(key);
    const cached = this.cache.get(keyHash);
    if (cached && cached.expires > this.now()) return cached.caller;

    const api = this.api.withApiKey(key);
    let me: { id: string; auth: { kind: string; scopes: string[] } };
    try {
      me = await api.request("/api/auth/me");
    } catch (err) {
      this.cache.delete(keyHash);
      if (err instanceof PriceWatchApiError && (err.status === 401 || err.status === 403)) {
        throw new AuthError(401, "Ongeldige of ingetrokken API-sleutel");
      }
      throw new AuthError(503, "PriceWatch API niet bereikbaar");
    }
    if (me.auth.kind !== "api_key") throw new AuthError(401, "Alleen API-sleutels zijn toegestaan");
    const caller: Caller = { userId: me.id, scopes: me.auth.scopes, keyHash, api };
    if (this.cache.size > 1000) this.cache.clear();
    this.cache.set(keyHash, { caller, expires: this.now() + this.cacheMs });
    return caller;
  }
}

/** Fixed-window rate limiter per key (in memory; one MCP instance). */
export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly max: number,
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Returns seconds to wait when the limit is exceeded, otherwise null. */
  hit(id: string): number | null {
    const t = this.now();
    let w = this.windows.get(id);
    if (!w || t - w.start >= this.windowMs) {
      w = { start: t, count: 0 };
      this.windows.set(id, w);
      if (this.windows.size > 10_000) this.windows.clear();
    }
    w.count += 1;
    if (w.count > this.max) return Math.max(1, Math.ceil((w.start + this.windowMs - t) / 1000));
    return null;
  }
}
