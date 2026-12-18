import { isIP } from "node:net";
import { registrableDomain } from "../util/url.js";

export class AccessDeniedError extends Error {
  constructor(
    message: string,
    readonly reason: "POLICY" | "ROBOTS" | "CAPTCHA" | "LOGIN" | "HTTP_STATUS" | "UNSAFE_URL",
  ) {
    super(message);
    this.name = "AccessDeniedError";
  }
}

export interface DomainPolicyOptions {
  /** Registrable domains that must never be fetched (e.g. after a retailer asked us to stop). */
  blockedDomains?: string[];
  /** If set, only these registrable domains may be fetched. */
  allowedDomains?: string[];
}

/**
 * Which hosts may be fetched at all. Blocks non-http(s) URLs, credentials in URLs,
 * IP literals, localhost/internal names and non-standard ports (SSRF protection), and
 * applies the configured allow/block lists.
 */
export class DomainPolicy {
  private readonly blocked: Set<string>;
  private readonly allowed: Set<string> | null;

  constructor(options: DomainPolicyOptions = {}) {
    this.blocked = new Set((options.blockedDomains ?? []).map((d) => d.toLowerCase()));
    this.allowed = options.allowedDomains
      ? new Set(options.allowedDomains.map((d) => d.toLowerCase()))
      : null;
  }

  /** Throws AccessDeniedError when the URL may not be fetched. */
  assertAllowed(url: URL): void {
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new AccessDeniedError(`Protocol not allowed: ${url.protocol}`, "UNSAFE_URL");
    }
    if (url.username || url.password)
      throw new AccessDeniedError("Credentials in URL", "UNSAFE_URL");
    if (url.port && url.port !== "80" && url.port !== "443") {
      throw new AccessDeniedError(`Port not allowed: ${url.port}`, "UNSAFE_URL");
    }
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (isIP(host) !== 0)
      throw new AccessDeniedError("IP address hosts are not allowed", "UNSAFE_URL");
    if (
      !host.includes(".") ||
      /(^|\.)(localhost|local|internal|intranet|lan|home|corp)$/.test(host)
    ) {
      throw new AccessDeniedError(`Internal host not allowed: ${host}`, "UNSAFE_URL");
    }
    const domain = registrableDomain(host);
    if (this.blocked.has(domain) || this.blocked.has(host)) {
      throw new AccessDeniedError(`Domain blocked by policy: ${domain}`, "POLICY");
    }
    if (this.allowed && !this.allowed.has(domain) && !this.allowed.has(host)) {
      throw new AccessDeniedError(`Domain not in allow list: ${domain}`, "POLICY");
    }
  }
}

/** Private, loopback, link-local and other non-public address ranges (IPv4 and IPv6). */
export function isPrivateAddress(address: string): boolean {
  const v = isIP(address);
  if (v === 4) {
    const [a, b] = address.split(".").map(Number) as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (v === 6) {
    const s = address.toLowerCase();
    if (s === "::" || s === "::1") return true;
    const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]!);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(s);
  }
  return true;
}

/**
 * Pages that ask for a CAPTCHA, a bot challenge or a login. We never try to get past
 * these: the source is skipped and the reason recorded.
 */
export function detectAccessBarrier(html: string): "CAPTCHA" | "LOGIN" | null {
  const sample = html.slice(0, 200_000).toLowerCase();
  if (
    /g-recaptcha|hcaptcha|cf-turnstile|captcha-delivery|px-captcha|challenge-platform|cf-chl-|are you a robot|ben je een robot|etes-vous un robot|sind sie ein roboter|verify you are human/.test(
      sample,
    )
  ) {
    return "CAPTCHA";
  }
  const hasPasswordField = /<input[^>]+type=["']?password/.test(sample);
  const hasProductData = /"@type"\s*:\s*"product"|itemtype=["'][^"']*schema\.org\/product/.test(
    sample,
  );
  if (hasPasswordField && !hasProductData) return "LOGIN";
  return null;
}
