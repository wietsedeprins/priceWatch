import { generateVAPIDKeys, sendNotification, WebPushError } from "web-push";
import { z } from "zod";
import { PermanentDeliveryError } from "./email.js";
import type { PushPayload } from "./templates/index.js";

export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export type PushResult = { status: "sent"; providerId: string } | { status: "gone" };

export interface PushSender {
  /** "gone" means the subscription no longer exists (404/410) and must be removed. */
  send(target: PushTarget, payload: PushPayload): Promise<PushResult>;
}

export const MAX_PUSH_PAYLOAD_BYTES = 3000;

/**
 * Hosts of the browser push services. The worker POSTs to a subscription's endpoint, so
 * only these are accepted (no SSRF via a crafted endpoint). Entries starting with "."
 * match subdomains.
 */
export const DEFAULT_PUSH_HOSTS = [
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
  ".push.apple.com",
  ".notify.windows.com",
];

const base64url = z.string().regex(/^[A-Za-z0-9_-]+$/);
const emptyToUndefined = (v: unknown) => (v === "" ? undefined : v);

export const pushEnvSchema = z.object({
  VAPID_PUBLIC_KEY: z.preprocess(emptyToUndefined, base64url.length(87).optional()),
  VAPID_PRIVATE_KEY: z.preprocess(emptyToUndefined, base64url.length(43).optional()),
  VAPID_SUBJECT: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^(mailto:[^@\s]+@[^@\s]+|https:\/\/\S+)$/, "mailto:… or https://…")
      .optional(),
  ),
  PUSH_ENDPOINT_HOSTS: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .optional()
      .transform((v) =>
        v
          ? v
              .split(",")
              .map((h) => h.trim().toLowerCase())
              .filter(Boolean)
          : DEFAULT_PUSH_HOSTS,
      ),
  ),
});
export type PushEnv = z.infer<typeof pushEnvSchema>;

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export function vapidConfigFromEnv(env: PushEnv): VapidConfig | null {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) return null;
  return {
    publicKey: env.VAPID_PUBLIC_KEY,
    privateKey: env.VAPID_PRIVATE_KEY,
    subject: env.VAPID_SUBJECT,
  };
}

export { generateVAPIDKeys };

/** Validate a subscription endpoint: https, default port, allowed push service host. */
export function isAllowedPushEndpoint(endpoint: string, allowedHosts: readonly string[]): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return allowedHosts.some((allowed) =>
    allowed.startsWith(".")
      ? host.endsWith(allowed) && host.length > allowed.length
      : host === allowed,
  );
}

export const pushSubscriptionSchema = z.object({
  endpoint: z.url().max(2000),
  expirationTime: z.number().int().nonnegative().nullable().optional(),
  keys: z.object({
    // P-256 public key (65 bytes) and auth secret (16 bytes), base64url.
    p256dh: base64url.min(80).max(100),
    auth: base64url.min(16).max(32),
  }),
});
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

type SendImpl = typeof sendNotification;

/** Web Push sender with VAPID. `sendImpl` is injectable so tests never hit push services. */
export class WebPushSender implements PushSender {
  constructor(
    private readonly vapid: VapidConfig,
    private readonly allowedHosts: readonly string[] = DEFAULT_PUSH_HOSTS,
    private readonly sendImpl: SendImpl = sendNotification,
  ) {}

  async send(target: PushTarget, payload: PushPayload): Promise<PushResult> {
    if (!isAllowedPushEndpoint(target.endpoint, this.allowedHosts)) {
      throw new PermanentDeliveryError("Push-endpoint niet toegestaan");
    }
    const body = JSON.stringify(payload);
    if (Buffer.byteLength(body) > MAX_PUSH_PAYLOAD_BYTES) {
      throw new PermanentDeliveryError("Pushbericht te groot");
    }
    try {
      const res = await this.sendImpl(target, body, {
        vapidDetails: {
          subject: this.vapid.subject,
          publicKey: this.vapid.publicKey,
          privateKey: this.vapid.privateKey,
        },
        TTL: 24 * 3600,
        urgency: "high",
        topic: payload.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || undefined,
        timeout: 15_000,
      });
      return { status: "sent", providerId: `push-${res.statusCode}` };
    } catch (err) {
      if (err instanceof WebPushError) {
        if (err.statusCode === 404 || err.statusCode === 410) return { status: "gone" };
        // Bad request / payload too large / unauthorised VAPID: retrying will not help.
        if ([400, 401, 403, 413].includes(err.statusCode)) {
          throw new PermanentDeliveryError(
            `Push ${err.statusCode}: ${err.body || err.message}`.slice(0, 500),
          );
        }
      }
      throw err; // 429, 5xx, network: retried
    }
  }
}

/** In-memory sender for tests: returns "gone" for endpoints listed in `gone`. */
export class MemoryPushSender implements PushSender {
  readonly sent: { target: PushTarget; payload: PushPayload }[] = [];
  readonly gone = new Set<string>();
  failNext = 0;
  async send(target: PushTarget, payload: PushPayload): Promise<PushResult> {
    if (this.gone.has(target.endpoint)) return { status: "gone" };
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error("push service unavailable");
    }
    this.sent.push({ target, payload });
    return { status: "sent", providerId: `memory-${this.sent.length}` };
  }
}
