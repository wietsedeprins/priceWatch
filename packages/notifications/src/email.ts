import { createTransport } from "nodemailer";
import { z } from "zod";

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /**
   * Idempotency key of the delivery. Used as a deterministic Message-ID, so a message
   * that is sent again after an unclear SMTP failure is recognisable as the same mail.
   */
  deliveryKey: string;
}

export interface EmailSender {
  send(message: EmailMessage): Promise<{ providerId: string }>;
}

/** Permanent failure (e.g. recipient rejected): retrying will not help. */
export class PermanentDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentDeliveryError";
  }
}

const emptyToUndefined = (v: unknown) => (v === "" ? undefined : v);

export const smtpEnvSchema = z.object({
  SMTP_HOST: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  /** true = implicit TLS (port 465); otherwise STARTTLS is required unless SMTP_INSECURE. */
  SMTP_SECURE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  /** Local mock SMTP only: allow plaintext without STARTTLS. Refused in production. */
  SMTP_INSECURE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  SMTP_USER: z.preprocess(emptyToUndefined, z.string().optional()),
  SMTP_PASSWORD: z.preprocess(emptyToUndefined, z.string().optional()),
  SMTP_FROM: z.preprocess(emptyToUndefined, z.string().min(3).optional()),
});
export type SmtpEnv = z.infer<typeof smtpEnvSchema>;

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  insecure: boolean;
  user?: string;
  password?: string;
  from: string;
}

/** SMTP configuration from the environment, or null when e-mail is not configured. */
export function smtpConfigFromEnv(env: SmtpEnv): SmtpConfig | null {
  if (!env.SMTP_HOST || !env.SMTP_FROM) return null;
  return {
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    insecure: env.SMTP_INSECURE,
    ...(env.SMTP_USER ? { user: env.SMTP_USER } : {}),
    ...(env.SMTP_PASSWORD ? { password: env.SMTP_PASSWORD } : {}),
    from: env.SMTP_FROM,
  };
}

/** Deterministic Message-ID for a delivery key. */
export function messageIdFor(deliveryKey: string, from: string): string {
  const domain = /@([^>\s]+)>?\s*$/.exec(from)?.[1] ?? "pricewatch.local";
  const safe = deliveryKey.replace(/[^A-Za-z0-9._-]/g, "-");
  return `<${safe}@${domain}>`;
}

/** SMTP sender (nodemailer). TLS is required unless explicitly marked insecure (mock SMTP). */
export class SmtpEmailSender implements EmailSender {
  private readonly transport: ReturnType<typeof createTransport>;

  constructor(private readonly config: SmtpConfig) {
    this.transport = createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      requireTLS: !config.secure && !config.insecure,
      ignoreTLS: config.insecure,
      ...(config.user ? { auth: { user: config.user, pass: config.password ?? "" } } : {}),
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
    });
  }

  async send(message: EmailMessage): Promise<{ providerId: string }> {
    try {
      const info = await this.transport.sendMail({
        from: this.config.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        messageId: messageIdFor(message.deliveryKey, this.config.from),
        headers: {
          "Auto-Submitted": "auto-generated",
          "X-PriceWatch-Delivery": message.deliveryKey,
        },
      });
      if (info.rejected.length > 0 && info.accepted.length === 0) {
        throw new PermanentDeliveryError("Ontvanger geweigerd door de SMTP-server");
      }
      return { providerId: String(info.messageId) };
    } catch (err) {
      const code = (err as { responseCode?: number }).responseCode;
      // 5xx SMTP replies are permanent (bad recipient, policy); 4xx and network errors are retried.
      if (err instanceof PermanentDeliveryError) throw err;
      if (code !== undefined && code >= 500 && code < 600) {
        throw new PermanentDeliveryError(`SMTP ${code}: ${(err as Error).message}`.slice(0, 500));
      }
      throw err;
    }
  }

  async verify(): Promise<boolean> {
    return this.transport.verify();
  }

  close(): void {
    this.transport.close();
  }
}

/** In-memory sender for tests and local development without SMTP. */
export class MemoryEmailSender implements EmailSender {
  readonly sent: EmailMessage[] = [];
  async send(message: EmailMessage): Promise<{ providerId: string }> {
    this.sent.push(message);
    return { providerId: `memory-${this.sent.length}` };
  }
}
