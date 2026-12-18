import { createECDH, randomBytes } from "node:crypto";
import { generateRequestDetails, WebPushError } from "web-push";
import { describe, expect, it, vi } from "vitest";
import {
  formatEuro,
  formatPercent,
  generateVAPIDKeys,
  isAllowedPushEndpoint,
  messageIdFor,
  PermanentDeliveryError,
  pushEnvSchema,
  pushForPriceAlert,
  pushSubscriptionSchema,
  renderDailyReport,
  renderPriceAlert,
  renderSystemError,
  renderTestNotification,
  smtpConfigFromEnv,
  smtpEnvSchema,
  WebPushSender,
  DEFAULT_PUSH_HOSTS,
  type PriceAlertData,
} from "../src/index.js";

const ctx = { appUrl: "https://pricewatch.example.be" };
const alert: PriceAlertData = {
  alertId: "6f1c1e9e-8a40-4c43-9a59-6a8d1f1c2b3a",
  productName: "Acme <Blender> 3000",
  ruleType: "BELOW_THRESHOLD",
  message: "Totaalprijs € 1.299,99 ligt onder je drempel van € 1.300,00",
  observedPrice: "1299.99",
  thresholdPrice: "1300.00",
  changePercent: "-8.33",
  retailer: "Shop & Co",
  country: "BE",
  offerUrl: "https://shop.example.be/p/1?a=1&b=2",
  createdAt: new Date("2027-03-28T05:03:00Z"),
};

function browserSubscription() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    endpoint: "https://fcm.googleapis.com/fcm/send/abc123",
    keys: {
      p256dh: ecdh.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    },
  };
}

describe("formatting", () => {
  it("formats euros nl-BE without floating point", () => {
    expect(formatEuro("1299.5")).toBe("€ 1.299,50");
    expect(formatEuro("0.99")).toBe("€ 0,99");
    expect(formatEuro("1234567.00")).toBe("€ 1.234.567,00");
    expect(formatPercent("-8.33")).toBe("-8,33%");
    expect(formatPercent("12.00")).toBe("+12,00%");
  });
});

describe("e-mail templates", () => {
  it("renders a price alert as escaped HTML and plain text", () => {
    const mail = renderPriceAlert(alert, ctx);
    expect(mail.subject).toBe("Prijs onder je drempel: Acme <Blender> 3000 voor € 1.299,99");
    expect(mail.html).toContain("Acme &lt;Blender&gt; 3000");
    expect(mail.html).not.toContain("<Blender>");
    expect(mail.html).toContain('href="https://shop.example.be/p/1?a=1&amp;b=2"');
    expect(mail.html).toContain("Shop &amp; Co (BE)");
    expect(mail.html).toContain("-8,33%");
    expect(mail.html).toContain("https://pricewatch.example.be/meldingen");
    expect(mail.html).toMatch(/max-width:600px/);
    expect(mail.text).toContain("Totaalprijs: € 1.299,99");
    expect(mail.text).toContain("Winkel: Shop & Co (BE)");
    expect(mail.text).toContain("Aanbod: https://shop.example.be/p/1?a=1&b=2");
    expect(mail.text).toContain("28 maart 2027 om 07:03");
  });

  it("never links to non-http offer URLs", () => {
    const mail = renderPriceAlert({ ...alert, offerUrl: "javascript:alert(1)" }, ctx);
    expect(mail.html).not.toContain("javascript:");
    expect(mail.html).toContain("https://pricewatch.example.be/alerts?alert=");
  });

  it("renders the daily report, system error and test notification", () => {
    const report = renderDailyReport(
      {
        date: "2027-03-28",
        alertsToday: 1,
        products: [
          {
            name: "Blender",
            bestTotalPrice: "99.00",
            changePercent: "-5.00",
            lowestEver: "99.00",
            status: "COMPLETED",
            retailer: "Shop BE (BE)",
          },
          {
            name: "Toaster",
            bestTotalPrice: null,
            changePercent: null,
            lowestEver: null,
            status: null,
          },
        ],
      },
      ctx,
    );
    expect(report.subject).toBe("PriceWatch dagrapport - zondag 28 maart 2027");
    expect(report.text).toContain("- Blender: € 99,00 (-5,00%) [OK]");
    expect(report.text).toContain("- Toaster: Geen geldige prijs [Niet gecontroleerd]");
    expect(report.html).toContain("Vandaag was er 1 prijsalert.");

    const error = renderSystemError(
      { title: "Prijscontrole mislukt", detail: "<script>x</script>", occurredAt: new Date() },
      ctx,
    );
    expect(error.html).toContain("&lt;script&gt;");
    expect(error.html).not.toContain("<script>");
    expect(renderTestNotification(new Date(), ctx).subject).toBe("PriceWatch testmelding");
  });

  it("uses a deterministic Message-ID per delivery", () => {
    expect(messageIdFor("alert_1_2", "PriceWatch <alerts@example.be>")).toBe(
      "<alert_1_2@example.be>",
    );
    expect(messageIdFor("a:b/c", "alerts@example.be")).toBe("<a-b-c@example.be>");
  });

  it("reads SMTP configuration (optional, TLS by default)", () => {
    expect(smtpConfigFromEnv(smtpEnvSchema.parse({}))).toBeNull();
    const cfg = smtpConfigFromEnv(
      smtpEnvSchema.parse({
        SMTP_HOST: "smtp.example.be",
        SMTP_FROM: "a@example.be",
        SMTP_PORT: "465",
        SMTP_SECURE: "true",
      }),
    );
    expect(cfg).toMatchObject({
      host: "smtp.example.be",
      port: 465,
      secure: true,
      insecure: false,
    });
  });
});

describe("push payloads and subscriptions", () => {
  it("keeps the push payload minimal (no prices of other offers, URLs or e-mail)", () => {
    const payload = pushForPriceAlert(alert);
    expect(Object.keys(payload).sort()).toEqual(["alertId", "body", "tag", "title", "url"]);
    expect(payload.url).toBe(`/alerts?alert=${alert.alertId}`);
    expect(JSON.stringify(payload)).not.toContain("shop.example.be");
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThan(400);
  });

  it("only accepts https endpoints of known push services (no SSRF)", () => {
    const ok = [
      "https://fcm.googleapis.com/fcm/send/x",
      "https://updates.push.services.mozilla.com/wpush/v2/x",
      "https://web.push.apple.com/QG",
      "https://wns2-db5p.notify.windows.com/w/?token=x",
    ];
    for (const url of ok) expect(isAllowedPushEndpoint(url, DEFAULT_PUSH_HOSTS)).toBe(true);
    const bad = [
      "http://fcm.googleapis.com/fcm/send/x",
      "https://fcm.googleapis.com:8443/x",
      "https://127.0.0.1/x",
      "https://evil.example/fcm.googleapis.com",
      "https://fcm.googleapis.com.evil.example/x",
      "https://user:pw@fcm.googleapis.com/x",
      "https://notify.windows.com/x",
      "not a url",
    ];
    for (const url of bad) expect(isAllowedPushEndpoint(url, DEFAULT_PUSH_HOSTS)).toBe(false);
  });

  it("validates browser subscriptions", () => {
    expect(pushSubscriptionSchema.safeParse(browserSubscription()).success).toBe(true);
    expect(
      pushSubscriptionSchema.safeParse({ endpoint: "https://x", keys: { p256dh: "a", auth: "b" } })
        .success,
    ).toBe(false);
  });

  it("validates VAPID configuration", () => {
    const keys = generateVAPIDKeys();
    const env = pushEnvSchema.parse({
      VAPID_PUBLIC_KEY: keys.publicKey,
      VAPID_PRIVATE_KEY: keys.privateKey,
      VAPID_SUBJECT: "mailto:admin@example.be",
    });
    expect(env.PUSH_ENDPOINT_HOSTS).toEqual(DEFAULT_PUSH_HOSTS);
    expect(pushEnvSchema.safeParse({ VAPID_SUBJECT: "admin@example.be" }).success).toBe(false);
  });
});

describe("WebPushSender (mocked push service)", () => {
  const vapid = { ...generateVAPIDKeys(), subject: "mailto:admin@example.be" };

  it("encrypts the payload and signs with VAPID (real web-push request, no network)", async () => {
    const sub = browserSubscription();
    let request: ReturnType<typeof generateRequestDetails> | undefined;
    const sendImpl = vi.fn(async (target: typeof sub, body: string, options: object) => {
      request = generateRequestDetails(target, body, options as never);
      return { statusCode: 201, body: "", headers: {} };
    });
    const sender = new WebPushSender(vapid, DEFAULT_PUSH_HOSTS, sendImpl as never);
    const result = await sender.send(sub, pushForPriceAlert(alert));
    expect(result).toEqual({ status: "sent", providerId: "push-201" });
    expect(request!.endpoint).toBe(sub.endpoint);
    expect(request!.method).toBe("POST");
    expect(request!.headers.Authorization).toMatch(/^vapid t=.+, k=.+$/);
    expect(request!.headers["Content-Encoding"]).toBe("aes128gcm");
    expect(request!.headers.TTL).toBe(86400);
    expect(request!.headers.Urgency).toBe("high");
    // The body is encrypted: the plaintext must not appear.
    expect(Buffer.from(request!.body as Buffer).toString("utf8")).not.toContain("Acme");
    // The private key is never sent.
    expect(JSON.stringify(request!.headers)).not.toContain(vapid.privateKey);
  });

  const failing = (statusCode: number) =>
    new WebPushSender(vapid, DEFAULT_PUSH_HOSTS, (async () => {
      throw new WebPushError("failed", statusCode, {}, "body", "https://fcm.googleapis.com/x");
    }) as never);

  it("reports expired subscriptions (404/410) as gone", async () => {
    const sub = browserSubscription();
    await expect(failing(410).send(sub, pushForPriceAlert(alert))).resolves.toEqual({
      status: "gone",
    });
    await expect(failing(404).send(sub, pushForPriceAlert(alert))).resolves.toEqual({
      status: "gone",
    });
  });

  it("treats 400/403/413 as permanent and 429/5xx as retryable", async () => {
    const sub = browserSubscription();
    await expect(failing(403).send(sub, pushForPriceAlert(alert))).rejects.toBeInstanceOf(
      PermanentDeliveryError,
    );
    await expect(failing(413).send(sub, pushForPriceAlert(alert))).rejects.toBeInstanceOf(
      PermanentDeliveryError,
    );
    const retry = failing(503).send(sub, pushForPriceAlert(alert));
    await expect(retry).rejects.toBeInstanceOf(WebPushError);
    await expect(retry).rejects.not.toBeInstanceOf(PermanentDeliveryError);
  });

  it("refuses endpoints outside the allowlist and oversized payloads before sending", async () => {
    const sendImpl = vi.fn();
    const sender = new WebPushSender(vapid, DEFAULT_PUSH_HOSTS, sendImpl as never);
    const sub = { ...browserSubscription(), endpoint: "https://169.254.169.254/latest" };
    await expect(sender.send(sub, pushForPriceAlert(alert))).rejects.toThrow("niet toegestaan");
    const big = { ...pushForPriceAlert(alert), body: "x".repeat(5000) };
    await expect(sender.send(browserSubscription(), big)).rejects.toThrow("te groot");
    expect(sendImpl).not.toHaveBeenCalled();
  });
});
