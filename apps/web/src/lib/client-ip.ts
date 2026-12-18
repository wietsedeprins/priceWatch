import { isIP } from "node:net";

/**
 * The browser's IP address as set by Caddy (`X-Real-IP {remote_host}`; Caddy replaces any
 * value the client sent). Forwarded to the API as `X-Forwarded-For` so per-IP rate limits
 * (login!) apply per visitor instead of to the web container as a whole. Anything that is
 * not a single, valid IP address is ignored.
 */
export function clientIpFrom(realIp: string | null | undefined): string | null {
  if (!realIp) return null;
  const value = realIp.trim();
  return isIP(value) ? value : null;
}
