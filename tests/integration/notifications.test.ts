import {
  DEFAULT_PUSH_HOSTS,
  generateVAPIDKeys,
  MemoryPushSender,
  SmtpEmailSender,
} from "@pricewatch/notifications";
import { createLogger, OUTBOX_EVENTS, QUEUE_NAMES } from "@pricewatch/shared";
import { Queue, QueueEvents, Worker } from "bullmq";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { simpleParser, type ParsedMail } from "mailparser";
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  deliverOutboxEvent,
  RetryableDeliveryError,
  type DeliveryDeps,
} from "../../apps/notification-worker/src/deliver.js";
import { createNotificationProcessor } from "../../apps/notification-worker/src/processor.js";
import { markCheckFailed, queueDailyReport } from "../../apps/worker/src/price-check/check.js";
import { relayOutbox } from "../../apps/worker/src/price-check/outbox.js";
import { makeApp, makeUser, prisma, resetDatabase, type TestUser } from "./helpers.js";
import { REDIS_URL } from "./setup.js";

const logger = createLogger({ service: "test", level: "silent" });
const APP_URL = "https://pricewatch.example.be";
const VAPID = generateVAPIDKeys();

// ---------------------------------------------------------------- mock SMTP server

interface Received {
  to: string[];
  mail: ParsedMail;
}
const received: Received[] = [];
let smtp: SMTPServer;
let smtpPort: number;

beforeAll(async () => {
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    logger: false,
    onRcptTo(address, _session, cb) {
      if (address.address.startsWith("reject")) {
        const err = Object.assign(new Error("Mailbox unavailable"), { responseCode: 550 });
        return cb(err);
      }
      cb();
    },
    onData(stream, session, cb) {
      const chunks: Buffer[] = [];
      stream.on("data", (c: Buffer) => chunks.push(c));
      stream.on("end", () => {
        simpleParser(Buffer.concat(chunks))
          .then((mail) => {
            received.push({ to: session.envelope.rcptTo.map((r) => r.address), mail });
            cb();
          })
          .catch(cb);
      });
    },
  });
  await new Promise<void>((resolve) => smtp.listen(0, "127.0.0.1", resolve));
  smtpPort = (smtp.server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((resolve) => smtp.close(() => resolve()));
  await prisma.$disconnect();
});

function smtpSender(port = smtpPort) {
  return new SmtpEmailSender({
    host: "127.0.0.1",
    port,
    secure: false,
    insecure: true,
    from: "PriceWatch <alerts@pricewatch.example.be>",
  });
}

function browserSubscription(n = 1) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/device-${n}-${randomUUID()}`,
    keys: {
      p256dh: ecdh.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    },
  };
}

// ---------------------------------------------------------------- fixtures

let user: TestUser;
let push: MemoryPushSender;
let email: SmtpEmailSender;

beforeEach(async () => {
  await resetDatabase();
  received.length = 0;
  user = await makeUser();
  push = new MemoryPushSender();
  email = smtpSender();
});

const deps = (overrides: Partial<DeliveryDeps> = {}): DeliveryDeps => ({
  prisma,
  logger,
  email,
  push,
  appUrl: APP_URL,
  ...overrides,
});

async function addSubscriptions(n: number) {
  const channel = await prisma.notificationChannel.upsert({
    where: {
      userId_type_destination: { userId: user.id, type: "WEB_PUSH", destination: "web-push" },
    },
    create: { userId: user.id, type: "WEB_PUSH", destination: "web-push" },
    update: {},
  });
  const subs = [];
  for (let i = 1; i <= n; i++) {
    const s = browserSubscription(i);
    subs.push(
      await prisma.pushSubscription.create({
        data: { userId: user.id, endpoint: s.endpoint, p256dh: s.keys.p256dh, auth: s.keys.auth },
      }),
    );
  }
  return { channel, subs };
}

/** An alert with its outbox event, as the price engine creates them (one transaction). */
async function createAlert(observedPrice = "99.99") {
  const product = await prisma.product.create({ data: { name: "Acme Blender 3000" } });
  const tracked = await prisma.trackedProduct.create({
    data: { userId: user.id, productId: product.id },
  });
  const retailer = await prisma.retailer.create({
    data: { name: "Shop BE", country: "BE", baseUrl: "https://shop.example.be" },
  });
  const offer = await prisma.productOffer.create({
    data: {
      productId: product.id,
      retailerId: retailer.id,
      productUrl: "https://shop.example.be/p/1",
      productPrice: observedPrice,
      shippingCost: "0.00",
      totalPrice: observedPrice,
      country: "BE",
    },
  });
  return prisma.$transaction(async (tx) => {
    const alert = await tx.alert.create({
      data: {
        trackedProductId: tracked.id,
        offerId: offer.id,
        ruleType: "BELOW_THRESHOLD",
        observedPrice,
        thresholdPrice: "100.00",
        dedupeKey: randomUUID(),
      },
    });
    const details = {
      alertId: alert.id,
      userId: user.id,
      message: `Totaalprijs € ${observedPrice.replace(".", ",")} ligt onder je drempel van € 100,00`,
      referencePrice: null,
      changePercent: "-5.00",
    };
    await tx.alertEvent.create({
      data: { alertId: alert.id, eventType: "created", payload: details },
    });
    const event = await tx.outboxEvent.create({
      data: { eventType: OUTBOX_EVENTS.alertCreated, aggregateId: alert.id, payload: details },
    });
    return { alert, event, tracked, product };
  });
}

const logs = () => prisma.notificationLog.findMany({ orderBy: { createdAt: "asc" } });

// ---------------------------------------------------------------- delivery

describe("price alert delivery (mock SMTP + mocked push service)", () => {
  it("sends the e-mail and a push to every device, logs each delivery and marks the alert SENT", async () => {
    await addSubscriptions(2);
    const { alert, event } = await createAlert();
    const summary = await deliverOutboxEvent(deps(), event.id, { finalAttempt: false });
    expect(summary).toMatchObject({ kind: "PRICE_ALERT", targets: 3, sent: 3, failedRetryable: 0 });

    expect(received).toHaveLength(1);
    const { mail, to } = received[0]!;
    expect(to).toEqual([user.email]);
    expect(mail.subject).toBe("Prijs onder je drempel: Acme Blender 3000 voor € 99,99");
    expect(mail.messageId).toBe(
      `<alert_${alert.id}_${(await logs())[0]!.channelId}@pricewatch.example.be>`,
    );
    expect(mail.headers.get("auto-submitted")).toBe("auto-generated");
    expect(mail.text).toContain("Totaalprijs: € 99,99");
    expect(mail.html).toContain("Bekijk het aanbod");

    expect(push.sent).toHaveLength(2);
    expect(push.sent[0]!.payload).toEqual({
      title: "Prijs onder je drempel: Acme Blender 3000",
      body: "Totaalprijs € 99,99 ligt onder je drempel van € 100,00",
      url: `/alerts?alert=${alert.id}`,
      tag: `alert-${alert.id}`,
      alertId: alert.id,
    });

    const rows = await logs();
    expect(rows.map((l) => [l.kind, l.status, l.attempts])).toEqual([
      ["PRICE_ALERT", "SENT", 1],
      ["PRICE_ALERT", "SENT", 1],
      ["PRICE_ALERT", "SENT", 1],
    ]);
    expect(rows.every((l) => l.sentAt && !l.claimedAt && l.outboxEventId === event.id)).toBe(true);
    expect((await prisma.alert.findUniqueOrThrow({ where: { id: alert.id } })).status).toBe("SENT");
    const events = await prisma.alertEvent.findMany({ where: { alertId: alert.id } });
    expect(events.map((e) => e.eventType).sort()).toEqual(["created", "notification.sent"]);
    const sub = await prisma.pushSubscription.findFirstOrThrow();
    expect(sub.lastSuccessAt).not.toBeNull();
  });

  it("never sends twice when the job runs again or concurrently", async () => {
    await addSubscriptions(1);
    const { event } = await createAlert();
    await Promise.all([
      deliverOutboxEvent(deps(), event.id, { finalAttempt: false }).catch((e) => e),
      deliverOutboxEvent(deps(), event.id, { finalAttempt: false }).catch((e) => e),
    ]);
    const again = await deliverOutboxEvent(deps(), event.id, { finalAttempt: false });
    expect(again).toMatchObject({ sent: 0, alreadySent: 2 });
    expect(received).toHaveLength(1);
    expect(push.sent).toHaveLength(1);
    expect(await prisma.notificationLog.count()).toBe(2);
  });

  it("retries only the failed delivery and ends SENT (push service temporarily down)", async () => {
    await addSubscriptions(1);
    const { alert, event } = await createAlert();
    push.failNext = 1;
    const first = deliverOutboxEvent(deps(), event.id, { finalAttempt: false });
    await expect(first).rejects.toBeInstanceOf(RetryableDeliveryError);
    expect((await prisma.alert.findUniqueOrThrow({ where: { id: alert.id } })).status).toBe(
      "PARTIAL",
    );
    const failed = (await logs()).find((l) => l.pushSubscriptionId);
    expect(failed).toMatchObject({
      status: "FAILED",
      attempts: 1,
      errorMessage: "push service unavailable",
    });

    const second = await deliverOutboxEvent(deps(), event.id, { finalAttempt: false });
    expect(second).toMatchObject({ sent: 1, alreadySent: 1 });
    expect(received).toHaveLength(1); // the e-mail was not sent again
    expect(push.sent).toHaveLength(1);
    expect((await prisma.alert.findUniqueOrThrow({ where: { id: alert.id } })).status).toBe("SENT");
    expect((await logs()).find((l) => l.pushSubscriptionId)).toMatchObject({
      status: "SENT",
      attempts: 2,
    });
  });

  it("records a still failing delivery on the last attempt without throwing", async () => {
    const { alert, event } = await createAlert();
    const down = smtpSender(1); // nothing listens on port 1
    const summary = await deliverOutboxEvent(deps({ email: down }), event.id, {
      finalAttempt: true,
    });
    expect(summary).toMatchObject({ targets: 1, sent: 0, failedRetryable: 1 });
    expect((await prisma.alert.findUniqueOrThrow({ where: { id: alert.id } })).status).toBe(
      "FAILED",
    );
    expect((await logs())[0]).toMatchObject({ status: "FAILED", attempts: 1 });
  });

  it("removes expired push subscriptions (410) and keeps delivering to the others", async () => {
    const { subs } = await addSubscriptions(2);
    push.gone.add(subs[0]!.endpoint);
    const { alert, event } = await createAlert();
    const summary = await deliverOutboxEvent(deps(), event.id, { finalAttempt: false });
    expect(summary).toMatchObject({
      targets: 3,
      sent: 2,
      subscriptionsRemoved: 1,
      failedRetryable: 0,
    });
    expect(await prisma.pushSubscription.count()).toBe(1);
    const gone = (await logs()).find((l) => l.errorMessage?.includes("bestaat niet meer"));
    expect(gone).toMatchObject({ status: "FAILED", pushSubscriptionId: null });
    expect((await prisma.alert.findUniqueOrThrow({ where: { id: alert.id } })).status).toBe(
      "PARTIAL",
    );
  });

  it("treats a rejected recipient (SMTP 550) as permanent: no retry", async () => {
    await prisma.notificationChannel.updateMany({
      where: { userId: user.id },
      data: { destination: "reject@example.test" },
    });
    const { event } = await createAlert();
    const summary = await deliverOutboxEvent(deps(), event.id, { finalAttempt: false });
    expect(summary).toMatchObject({ failedPermanently: 1, failedRetryable: 0 });
    expect((await logs())[0]!.errorMessage).toMatch(/550/);
  });

  it("takes over a delivery claimed by a crashed worker after the claim expires", async () => {
    const { event, alert } = await createAlert();
    const channel = await prisma.notificationChannel.findFirstOrThrow({
      where: { userId: user.id },
    });
    await prisma.notificationLog.create({
      data: {
        deliveryKey: `alert_${alert.id}_${channel.id}`,
        alertId: alert.id,
        channelId: channel.id,
        claimedAt: new Date(Date.now() - 60 * 60_000),
        attempts: 1,
      },
    });
    const summary = await deliverOutboxEvent(deps(), event.id, { finalAttempt: false });
    expect(summary.sent).toBe(1);
    expect((await logs())[0]).toMatchObject({ status: "SENT", attempts: 2 });

    // A fresh claim held by another worker is left alone.
    const second = await createAlert("98.00");
    await prisma.notificationLog.create({
      data: {
        deliveryKey: `alert_${second.alert.id}_${channel.id}`,
        alertId: second.alert.id,
        channelId: channel.id,
        claimedAt: new Date(),
      },
    });
    await expect(
      deliverOutboxEvent(deps(), second.event.id, { finalAttempt: false }),
    ).rejects.toBeInstanceOf(RetryableDeliveryError);
    expect(received).toHaveLength(1);
  });

  it("skips disabled channels and records alerts without any channel", async () => {
    await prisma.notificationChannel.updateMany({
      where: { userId: user.id },
      data: { enabled: false },
    });
    const { alert, event } = await createAlert();
    const summary = await deliverOutboxEvent(deps(), event.id, { finalAttempt: false });
    expect(summary.targets).toBe(0);
    expect(received).toHaveLength(0);
    const events = await prisma.alertEvent.findMany({ where: { alertId: alert.id } });
    expect(events.map((e) => e.eventType)).toContain("notification.skipped");
  });

  it("fails permanently when SMTP or VAPID is not configured", async () => {
    await addSubscriptions(1);
    const { event } = await createAlert();
    const summary = await deliverOutboxEvent(deps({ email: null, push: null }), event.id, {
      finalAttempt: false,
    });
    expect(summary).toMatchObject({ targets: 2, failedPermanently: 2, failedRetryable: 0 });
    expect((await logs()).map((l) => l.errorMessage).sort()).toEqual([
      "E-mail (SMTP) is niet geconfigureerd",
      "Web Push (VAPID) is niet geconfigureerd",
    ]);
  });
});

describe("daily report, system errors and test notifications", () => {
  it("queues one daily report per user and day and sends it by e-mail only", async () => {
    await addSubscriptions(1);
    await prisma.userSettings.update({ where: { userId: user.id }, data: { dailyReport: true } });
    const { tracked } = await createAlert("89.00");
    await prisma.priceCheck.create({
      data: {
        trackedProductId: tracked.id,
        checkKey: "check_x_20271215",
        trigger: "DAILY",
        status: "COMPLETED",
        bestTotalPrice: "89.00",
        changePercent: "-10.00",
        historicalLow: "95.00",
        startedAt: new Date("2027-12-15T06:00:00Z"),
        finishedAt: new Date("2027-12-15T06:02:00Z"),
      },
    });
    expect(await queueDailyReport(prisma, { userId: user.id, checkDate: "2027-12-15" })).toEqual({
      queued: true,
    });
    expect(await queueDailyReport(prisma, { userId: user.id, checkDate: "2027-12-15" })).toEqual({
      queued: false,
    });
    const event = await prisma.outboxEvent.findFirstOrThrow({
      where: { eventType: OUTBOX_EVENTS.dailyReport },
    });

    const summary = await deliverOutboxEvent(deps(), event.id, { finalAttempt: false });
    expect(summary).toMatchObject({ kind: "DAILY_REPORT", targets: 1, sent: 1 });
    expect(push.sent).toHaveLength(0);
    expect(received[0]!.mail.subject).toBe("PriceWatch dagrapport - woensdag 15 december 2027");
    expect(received[0]!.mail.text).toContain("- Acme Blender 3000: € 89,00 (-10,00%) [OK]");
  });

  it("sends no daily report when the user switched it off", async () => {
    await queueDailyReport(prisma, { userId: user.id, checkDate: "2027-12-15" });
    const event = await prisma.outboxEvent.findFirstOrThrow();
    expect(await deliverOutboxEvent(deps(), event.id, { finalAttempt: false })).toMatchObject({
      status: "skipped",
    });
    expect(received).toHaveLength(0);
  });

  it("notifies a failed price check once, by e-mail and push", async () => {
    await addSubscriptions(1);
    const { tracked } = await createAlert();
    await prisma.priceCheck.create({
      data: { trackedProductId: tracked.id, checkKey: "check_y", trigger: "DAILY" },
    });
    const params = { checkKey: "check_y", trackedProductId: tracked.id, message: "boom" };
    await markCheckFailed(prisma, params);
    await markCheckFailed(prisma, params);
    expect(await prisma.priceCheck.findFirstOrThrow()).toMatchObject({
      status: "FAILED",
      errorMessage: "boom",
    });
    const events = await prisma.outboxEvent.findMany({
      where: { eventType: OUTBOX_EVENTS.systemError },
    });
    expect(events).toHaveLength(1);
    const summary = await deliverOutboxEvent(deps(), events[0]!.id, { finalAttempt: false });
    expect(summary).toMatchObject({ kind: "SYSTEM_ERROR", sent: 2 });
    expect(received[0]!.mail.subject).toBe("PriceWatch systeemfout: Prijscontrole mislukt");
    expect(received[0]!.mail.text).not.toContain("boom"); // no internals in notifications
    expect(push.sent[0]!.payload).toMatchObject({ tag: "system-error", url: "/" });
  });
});

// ---------------------------------------------------------------- API

describe("notification API", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await makeApp({
      push: { vapidPublicKey: VAPID.publicKey, allowedHosts: DEFAULT_PUSH_HOSTS },
      allowedOrigins: [APP_URL],
    });
  });
  afterAll(async () => app.close());

  const req = (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    payload?: unknown,
    headers = {},
  ) =>
    app.inject({
      method,
      url,
      headers: { ...user.headers, ...headers },
      ...(payload !== undefined ? { payload: payload as object } : {}),
    });

  it("creates the account e-mail as default channel and manages channels per user", async () => {
    const list = await req("GET", "/api/notifications/channels");
    expect(list.json()).toEqual([
      expect.objectContaining({ type: "EMAIL", destination: user.email, enabled: true }),
    ]);
    const created = await req("POST", "/api/notifications/channels", {
      type: "EMAIL",
      destination: "Second@Example.test",
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().destination).toBe("second@example.test");
    const dup = await req("POST", "/api/notifications/channels", {
      type: "EMAIL",
      destination: "second@example.test",
    });
    expect(dup.statusCode).toBe(409);
    const id = created.json().id as string;
    expect(
      (await req("PATCH", `/api/notifications/channels/${id}`, { enabled: false })).json().enabled,
    ).toBe(false);

    const other = await makeUser("other");
    const foreign = await app.inject({
      method: "DELETE",
      url: `/api/notifications/channels/${id}`,
      headers: other.headers,
    });
    expect(foreign.statusCode).toBe(404);
    expect((await req("DELETE", `/api/notifications/channels/${id}`)).statusCode).toBe(204);
    expect(
      await prisma.auditLog.count({ where: { action: { startsWith: "notification_channel." } } }),
    ).toBe(3);
  });

  it("manages push subscriptions: allowlisted endpoints only, ownership, no keys in responses", async () => {
    expect((await req("GET", "/api/push/vapid-public-key")).json()).toEqual({
      publicKey: VAPID.publicKey,
    });

    const sub = browserSubscription();
    const created = await req("POST", "/api/push/subscriptions", sub, { "user-agent": "Firefox" });
    expect(created.statusCode).toBe(201);
    expect((await req("POST", "/api/push/subscriptions", sub)).statusCode).toBe(200);
    const channels = (await req("GET", "/api/notifications/channels")).json() as {
      type: string;
      devices?: number;
    }[];
    expect(channels.find((c) => c.type === "WEB_PUSH")).toMatchObject({ devices: 1 });

    const devices = await req("GET", "/api/push/subscriptions");
    expect(devices.json()).toEqual([
      expect.objectContaining({ service: "fcm.googleapis.com", active: true }),
    ]);
    expect(devices.body).not.toContain(sub.keys.auth);
    expect(devices.body).not.toContain(sub.endpoint);

    const ssrf = { ...browserSubscription(), endpoint: "https://169.254.169.254/latest/meta-data" };
    expect((await req("POST", "/api/push/subscriptions", ssrf)).statusCode).toBe(400);
    expect(
      (await req("POST", "/api/push/subscriptions", { endpoint: sub.endpoint })).statusCode,
    ).toBe(400);

    const other = await makeUser("other");
    const foreign = await app.inject({
      method: "DELETE",
      url: "/api/push/subscriptions",
      headers: other.headers,
      payload: { endpoint: sub.endpoint },
    });
    expect(foreign.statusCode).toBe(404);
    expect(
      (await req("DELETE", "/api/push/subscriptions", { endpoint: sub.endpoint })).statusCode,
    ).toBe(204);
    expect(await prisma.pushSubscription.count()).toBe(0);
  });

  it("answers 503 for push when VAPID is not configured", async () => {
    const plain = await makeApp();
    try {
      const res = await plain.inject({
        method: "GET",
        url: "/api/push/vapid-public-key",
        headers: user.headers,
      });
      expect(res.statusCode).toBe(503);
    } finally {
      await plain.close();
    }
  });

  it("queues a test notification through the outbox (once per minute)", async () => {
    const first = await req("POST", "/api/notifications/test", {});
    expect(first.statusCode).toBe(202);
    expect(first.json()).toEqual({ queued: true });
    expect((await req("POST", "/api/notifications/test", {})).json()).toEqual({ queued: false });
    const event = await prisma.outboxEvent.findFirstOrThrow({
      where: { eventType: OUTBOX_EVENTS.test },
    });
    await deliverOutboxEvent(deps(), event.id, { finalAttempt: false });
    expect(received[0]!.mail.subject).toBe("PriceWatch testmelding");

    const logsRes = await req("GET", "/api/notifications/logs?kind=TEST");
    expect(logsRes.json().data).toEqual([
      expect.objectContaining({
        kind: "TEST",
        status: "SENT",
        attempts: 1,
        channel: expect.objectContaining({ type: "EMAIL" }),
      }),
    ]);
    const other = await makeUser("other");
    const foreign = await app.inject({
      method: "GET",
      url: "/api/notifications/logs",
      headers: other.headers,
    });
    expect(foreign.json().data).toEqual([]);
  });

  it("blocks cross-site browser mutations (CSRF) but allows the app origin and non-browser clients", async () => {
    const evil = await req(
      "POST",
      "/api/notifications/test",
      {},
      { origin: "https://evil.example" },
    );
    expect(evil.statusCode).toBe(403);
    const crossSite = await req(
      "POST",
      "/api/notifications/test",
      {},
      { "sec-fetch-site": "cross-site" },
    );
    expect(crossSite.statusCode).toBe(403);
    expect((await req("POST", "/api/notifications/test", {}, { origin: APP_URL })).statusCode).toBe(
      202,
    );
    // Reads are not affected.
    expect(
      (
        await req("GET", "/api/notifications/channels", undefined, {
          origin: "https://evil.example",
        })
      ).statusCode,
    ).toBe(200);
  });

  it("stores the daily report preference in the settings", async () => {
    const res = await req("PATCH", "/api/settings", { dailyReport: true });
    expect(res.json().dailyReport).toBe(true);
  });
});

// ---------------------------------------------------------------- end to end

describe("outbox -> notifications queue -> worker (BullMQ)", () => {
  it("delivers an alert end to end exactly once", async () => {
    const connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
    const prefix = `pwtest-${randomUUID().slice(0, 8)}`;
    const queue = new Queue(QUEUE_NAMES.notifications, { connection, prefix });
    const events = new QueueEvents(QUEUE_NAMES.notifications, {
      connection: connection.duplicate(),
      prefix,
    });
    const worker = new Worker(
      QUEUE_NAMES.notifications,
      createNotificationProcessor(logger, {
        deliver: (id, opts) => deliverOutboxEvent(deps(), id, opts),
      }),
      { connection, prefix },
    );
    try {
      await events.waitUntilReady();
      await addSubscriptions(1);
      const { alert, event } = await createAlert();
      expect(await relayOutbox(prisma, queue, logger)).toEqual({ relayed: 1, failed: 0 });
      const job = await queue.getJob(`outbox_${event.id}`);
      const result = await job!.waitUntilFinished(events, 20_000);
      expect(result).toMatchObject({ sent: 2 });
      expect(received).toHaveLength(1);
      expect(push.sent).toHaveLength(1);
      expect((await prisma.alert.findUniqueOrThrow({ where: { id: alert.id } })).status).toBe(
        "SENT",
      );
    } finally {
      await worker.close();
      await events.close();
      await queue.obliterate({ force: true });
      await queue.close();
      await connection.quit();
    }
  });
});
