import { Prisma, type PrismaClient } from "@pricewatch/database";
import {
  PermanentDeliveryError,
  pushForPriceAlert,
  pushForSystemError,
  pushForTest,
  renderDailyReport,
  renderPriceAlert,
  renderSystemError,
  renderTestNotification,
  type DailyReportProduct,
  type EmailSender,
  type PushPayload,
  type PushSender,
  type RenderedEmail,
  type TemplateContext,
} from "@pricewatch/notifications";
import { localDate, OUTBOX_EVENTS, type Logger } from "@pricewatch/shared";
import { z } from "zod";

export { OUTBOX_EVENTS };

type Kind = "PRICE_ALERT" | "DAILY_REPORT" | "SYSTEM_ERROR" | "TEST";

export interface DeliveryDeps {
  prisma: PrismaClient;
  logger: Logger;
  /** Null when SMTP is not configured: e-mail deliveries fail permanently. */
  email: EmailSender | null;
  /** Null when VAPID is not configured: push deliveries fail permanently. */
  push: PushSender | null;
  appUrl: string;
  /** A claim older than this is considered abandoned (crashed worker). */
  claimTtlMs?: number;
  /** Push subscriptions are deactivated after this many consecutive failures. */
  maxPushFailures?: number;
  now?: () => Date;
}

export interface DeliverySummary {
  status: "delivered" | "skipped";
  reason?: string;
  kind?: Kind;
  targets: number;
  sent: number;
  alreadySent: number;
  failedPermanently: number;
  failedRetryable: number;
  subscriptionsRemoved: number;
}

/** Thrown when some deliveries can still succeed later: BullMQ retries the job. */
export class RetryableDeliveryError extends Error {
  constructor(public readonly summary: DeliverySummary) {
    super(
      `${summary.failedRetryable} of ${summary.targets} deliveries failed; retrying (sent: ${summary.sent + summary.alreadySent})`,
    );
    this.name = "RetryableDeliveryError";
  }
}

/** What to send, to whom, independent of the channel. */
interface Notification {
  kind: Kind;
  userId: string;
  /** Prefix of every delivery key: one delivery per notification per channel/device. */
  keyPrefix: string;
  alertId?: string;
  email: RenderedEmail;
  /** Null: not sent by push (daily report). */
  push: PushPayload | null;
  /** Only deliver to this channel (test notification). */
  channelId?: string;
}

interface Target {
  channelId: string;
  type: "EMAIL" | "WEB_PUSH";
  deliveryKey: string;
  address?: string;
  subscription?: { id: string; endpoint: string; p256dh: string; auth: string };
}

const alertPayload = z.object({ alertId: z.uuid() });
const reportPayload = z.object({ userId: z.uuid(), date: z.iso.date() });
const errorPayload = z.object({
  userId: z.uuid(),
  title: z.string().min(1).max(200),
  detail: z.string().max(2000),
  occurredAt: z.iso.datetime(),
});
const testPayload = z.object({ userId: z.uuid(), channelId: z.uuid().optional() });

const money = (d: Prisma.Decimal | null | undefined) => (d == null ? null : d.toFixed(2));

/**
 * Deliver one outbox event to every enabled channel of its user (e-mail addresses and the
 * user's push devices). Each delivery has a deterministic key (unique in notification_logs),
 * is claimed before sending and marked SENT afterwards, so retries and duplicate jobs only
 * re-attempt what has not been sent. Invalid push subscriptions (404/410) are removed.
 */
export async function deliverOutboxEvent(
  deps: DeliveryDeps,
  outboxEventId: string,
  opts: { finalAttempt: boolean },
): Promise<DeliverySummary> {
  const { prisma, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const empty = (reason: string): DeliverySummary => ({
    status: "skipped",
    reason,
    targets: 0,
    sent: 0,
    alreadySent: 0,
    failedPermanently: 0,
    failedRetryable: 0,
    subscriptionsRemoved: 0,
  });

  const event = await prisma.outboxEvent.findUnique({ where: { id: outboxEventId } });
  if (!event) return empty("Outbox event not found");
  const notification = await buildNotification(deps, event);
  if (!notification) return empty(`Nothing to deliver for ${event.eventType}`);

  const targets = await resolveTargets(prisma, notification, now());
  const summary: DeliverySummary = { ...empty(""), status: "delivered", kind: notification.kind };
  delete summary.reason;
  summary.targets = targets.length;

  for (const target of targets) {
    const outcome = await deliverOne(deps, notification, target, event.id, now);
    summary[outcome]++;
    if (outcome === "subscriptionsRemoved") summary.failedPermanently++;
  }

  if (notification.alertId) await updateAlertStatus(prisma, notification.alertId, summary, opts);

  logger.info(
    { outboxEventId, eventType: event.eventType, userId: notification.userId, ...summary },
    "Notification deliveries processed",
  );
  if (summary.failedRetryable > 0 && !opts.finalAttempt) throw new RetryableDeliveryError(summary);
  return summary;
}

type Outcome =
  "sent" | "alreadySent" | "failedPermanently" | "failedRetryable" | "subscriptionsRemoved";

async function deliverOne(
  deps: DeliveryDeps,
  n: Notification,
  target: Target,
  outboxEventId: string,
  now: () => Date,
): Promise<Outcome> {
  const { prisma, logger } = deps;
  const log = await ensureLog(prisma, n, target, outboxEventId);
  if (log.status === "SENT") return "alreadySent";

  // Claim: only one worker sends a delivery; an abandoned claim expires after claimTtlMs.
  const staleBefore = new Date(now().getTime() - (deps.claimTtlMs ?? 5 * 60_000));
  const claim = await prisma.notificationLog.updateMany({
    where: {
      id: log.id,
      status: { not: "SENT" },
      OR: [{ claimedAt: null }, { claimedAt: { lt: staleBefore } }],
    },
    data: { claimedAt: now(), lastAttemptAt: now(), attempts: { increment: 1 } },
  });
  if (claim.count === 0) {
    const current = await prisma.notificationLog.findUniqueOrThrow({ where: { id: log.id } });
    return current.status === "SENT" ? "alreadySent" : "failedRetryable";
  }

  const fail = async (message: string) =>
    prisma.notificationLog.update({
      where: { id: log.id },
      data: { status: "FAILED", claimedAt: null, errorMessage: message.slice(0, 1000) },
    });

  try {
    let providerId: string;
    if (target.type === "EMAIL") {
      if (!deps.email) throw new PermanentDeliveryError("E-mail (SMTP) is niet geconfigureerd");
      ({ providerId } = await deps.email.send({
        to: target.address!,
        subject: n.email.subject,
        text: n.email.text,
        html: n.email.html,
        deliveryKey: target.deliveryKey,
      }));
    } else {
      if (!deps.push) throw new PermanentDeliveryError("Web Push (VAPID) is niet geconfigureerd");
      const sub = target.subscription!;
      const result = await deps.push.send(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        n.push!,
      );
      if (result.status === "gone") {
        // The browser unsubscribed or the subscription expired: remove it for good.
        await prisma.$transaction([
          prisma.notificationLog.update({
            where: { id: log.id },
            data: {
              status: "FAILED",
              claimedAt: null,
              errorMessage: "Pushabonnement bestaat niet meer (verwijderd)",
            },
          }),
          prisma.pushSubscription.deleteMany({ where: { id: sub.id } }),
        ]);
        logger.info({ subscriptionId: sub.id }, "Invalid push subscription removed");
        return "subscriptionsRemoved";
      }
      providerId = result.providerId;
      await prisma.pushSubscription.updateMany({
        where: { id: sub.id },
        data: { lastSuccessAt: now(), failureCount: 0 },
      });
    }
    await prisma.notificationLog.update({
      where: { id: log.id },
      data: { status: "SENT", sentAt: now(), providerId, claimedAt: null, errorMessage: null },
    });
    return "sent";
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const permanent = err instanceof PermanentDeliveryError;
    await fail(message);
    if (target.subscription) await recordPushFailure(deps, target.subscription.id, permanent);
    logger.warn(
      { deliveryKey: target.deliveryKey, channel: target.type, permanent, err: message },
      "Notification delivery failed",
    );
    return permanent ? "failedPermanently" : "failedRetryable";
  }
}

async function recordPushFailure(deps: DeliveryDeps, subscriptionId: string, permanent: boolean) {
  const updated = await deps.prisma.pushSubscription.updateMany({
    where: { id: subscriptionId },
    data: { failureCount: { increment: 1 } },
  });
  if (updated.count === 0) return;
  const max = deps.maxPushFailures ?? 5;
  // Repeatedly failing or rejected subscriptions are switched off (cleanup).
  await deps.prisma.pushSubscription.updateMany({
    where: { id: subscriptionId, ...(permanent ? {} : { failureCount: { gte: max } }) },
    data: { active: false },
  });
}

async function ensureLog(prisma: PrismaClient, n: Notification, t: Target, outboxEventId: string) {
  const existing = await prisma.notificationLog.findUnique({
    where: { deliveryKey: t.deliveryKey },
  });
  if (existing) return existing;
  try {
    return await prisma.notificationLog.create({
      data: {
        deliveryKey: t.deliveryKey,
        kind: n.kind,
        alertId: n.alertId ?? null,
        outboxEventId,
        channelId: t.channelId,
        pushSubscriptionId: t.subscription?.id ?? null,
      },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return prisma.notificationLog.findUniqueOrThrow({ where: { deliveryKey: t.deliveryKey } });
    }
    throw err;
  }
}

async function resolveTargets(prisma: PrismaClient, n: Notification, now: Date): Promise<Target[]> {
  const channels = await prisma.notificationChannel.findMany({
    where: {
      userId: n.userId,
      enabled: true,
      user: { active: true },
      ...(n.channelId ? { id: n.channelId } : {}),
    },
    orderBy: [{ type: "asc" }, { createdAt: "asc" }],
  });
  const targets: Target[] = [];
  for (const ch of channels) {
    if (ch.type === "EMAIL") {
      targets.push({
        channelId: ch.id,
        type: "EMAIL",
        deliveryKey: `${n.keyPrefix}_${ch.id}`,
        address: ch.destination,
      });
    } else if (n.push) {
      const subs = await prisma.pushSubscription.findMany({
        where: {
          userId: n.userId,
          active: true,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
        orderBy: { createdAt: "asc" },
      });
      for (const s of subs) {
        targets.push({
          channelId: ch.id,
          type: "WEB_PUSH",
          deliveryKey: `${n.keyPrefix}_${ch.id}_${s.id}`,
          subscription: { id: s.id, endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth },
        });
      }
    }
  }
  return targets;
}

async function updateAlertStatus(
  prisma: PrismaClient,
  alertId: string,
  s: DeliverySummary,
  opts: { finalAttempt: boolean },
) {
  const delivered = s.sent + s.alreadySent;
  const settled = s.failedRetryable === 0 || opts.finalAttempt;
  if (s.targets === 0) {
    await prisma.alertEvent.create({
      data: {
        alertId,
        eventType: "notification.skipped",
        payload: { reason: "Geen actieve meldingskanalen" },
      },
    });
    return;
  }
  let status: "SENT" | "PARTIAL" | "FAILED" | null = null;
  if (delivered === s.targets) status = "SENT";
  else if (settled) status = delivered > 0 ? "PARTIAL" : "FAILED";
  else if (delivered > 0) status = "PARTIAL";
  if (!status) return;
  await prisma.$transaction([
    prisma.alert.updateMany({
      where: { id: alertId, status: { notIn: ["RESOLVED", status] } },
      data: { status },
    }),
    prisma.alertEvent.create({
      data: {
        alertId,
        eventType: `notification.${status.toLowerCase()}`,
        payload: {
          targets: s.targets,
          delivered,
          failedPermanently: s.failedPermanently,
          failedRetryable: s.failedRetryable,
        },
      },
    }),
  ]);
}

// ---------------------------------------------------------------- notification content

async function buildNotification(
  deps: DeliveryDeps,
  event: { id: string; eventType: string; payload: Prisma.JsonValue; createdAt: Date },
): Promise<Notification | null> {
  const { prisma, logger } = deps;
  switch (event.eventType) {
    case OUTBOX_EVENTS.alertCreated: {
      const p = alertPayload.safeParse(event.payload);
      if (!p.success) return invalid(logger, event);
      const alert = await prisma.alert.findUnique({
        where: { id: p.data.alertId },
        include: {
          trackedProduct: {
            include: {
              product: { select: { name: true } },
              user: { select: { id: true, settings: { select: { timezone: true } } } },
            },
          },
          offer: {
            select: { productUrl: true, country: true, retailer: { select: { name: true } } },
          },
          events: { where: { eventType: "created" }, take: 1, orderBy: { createdAt: "asc" } },
        },
      });
      if (!alert || alert.status === "RESOLVED") return null;
      const details = z
        .object({
          message: z.string(),
          referencePrice: z.string().nullable().optional(),
          changePercent: z.string().nullable().optional(),
        })
        .safeParse(alert.events[0]?.payload ?? event.payload);
      const data = {
        alertId: alert.id,
        productName: alert.trackedProduct.product.name,
        ruleType: alert.ruleType,
        message: details.success ? details.data.message : "Er is een nieuwe prijsalert",
        observedPrice: money(alert.observedPrice)!,
        thresholdPrice: money(alert.thresholdPrice),
        referencePrice: details.success ? (details.data.referencePrice ?? null) : null,
        changePercent: details.success ? (details.data.changePercent ?? null) : null,
        retailer: alert.offer?.retailer.name ?? null,
        country: alert.offer?.country ?? null,
        offerUrl: alert.offer?.productUrl ?? null,
        createdAt: alert.createdAt,
      };
      const ctx = context(deps, alert.trackedProduct.user.settings?.timezone);
      return {
        kind: "PRICE_ALERT",
        userId: alert.trackedProduct.userId,
        keyPrefix: `alert_${alert.id}`,
        alertId: alert.id,
        email: renderPriceAlert(data, ctx),
        push: pushForPriceAlert(data),
      };
    }
    case OUTBOX_EVENTS.dailyReport: {
      const p = reportPayload.safeParse(event.payload);
      if (!p.success) return invalid(logger, event);
      const report = await buildDailyReport(prisma, p.data.userId, p.data.date);
      if (!report) return null;
      return {
        kind: "DAILY_REPORT",
        userId: p.data.userId,
        keyPrefix: `evt_${event.id}`,
        email: renderDailyReport(report.data, context(deps, report.timeZone)),
        push: null,
      };
    }
    case OUTBOX_EVENTS.systemError: {
      const p = errorPayload.safeParse(event.payload);
      if (!p.success) return invalid(logger, event);
      const data = {
        title: p.data.title,
        detail: p.data.detail,
        occurredAt: new Date(p.data.occurredAt),
      };
      return {
        kind: "SYSTEM_ERROR",
        userId: p.data.userId,
        keyPrefix: `evt_${event.id}`,
        email: renderSystemError(data, context(deps)),
        push: pushForSystemError(data),
      };
    }
    case OUTBOX_EVENTS.test: {
      const p = testPayload.safeParse(event.payload);
      if (!p.success) return invalid(logger, event);
      return {
        kind: "TEST",
        userId: p.data.userId,
        keyPrefix: `evt_${event.id}`,
        email: renderTestNotification(event.createdAt, context(deps)),
        push: pushForTest(),
        ...(p.data.channelId ? { channelId: p.data.channelId } : {}),
      };
    }
    default:
      logger.warn({ eventType: event.eventType, outboxEventId: event.id }, "Unknown outbox event");
      return null;
  }
}

function invalid(logger: Logger, event: { id: string; eventType: string }): null {
  logger.error({ outboxEventId: event.id, eventType: event.eventType }, "Invalid outbox payload");
  return null;
}

function context(deps: DeliveryDeps, timeZone?: string | null): TemplateContext {
  return { appUrl: deps.appUrl, ...(timeZone ? { timeZone } : {}) };
}

/** Daily report content: the user's active products and the result of that day's check. */
async function buildDailyReport(prisma: PrismaClient, userId: string, date: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      active: true,
      settings: { select: { timezone: true, dailyReport: true } },
      trackedProducts: {
        where: { active: true },
        orderBy: { addedAt: "asc" },
        select: {
          id: true,
          product: { select: { name: true } },
          checks: { orderBy: [{ startedAt: "desc" }, { id: "asc" }], take: 5 },
        },
      },
    },
  });
  if (!user || !user.active || !user.settings?.dailyReport) return null;
  const timeZone = user.settings.timezone;
  const products: DailyReportProduct[] = [];
  const bestOfferIds: string[] = [];
  for (const tp of user.trackedProducts) {
    const today = tp.checks.find((c) => localDate(c.startedAt, timeZone) === date) ?? null;
    if (today?.bestOfferId) bestOfferIds.push(today.bestOfferId);
    let lowestEver = today?.historicalLow ?? null;
    if (today?.bestTotalPrice && (!lowestEver || today.bestTotalPrice.lessThan(lowestEver))) {
      lowestEver = today.bestTotalPrice;
    }
    products.push({
      name: tp.product.name,
      bestTotalPrice: money(today?.bestTotalPrice),
      changePercent: money(today?.changePercent),
      lowestEver: money(lowestEver),
      status: today?.status ?? null,
      retailer: today?.bestOfferId ?? null,
    });
  }
  const offers = await prisma.productOffer.findMany({
    where: { id: { in: bestOfferIds } },
    select: { id: true, country: true, retailer: { select: { name: true } } },
  });
  const names = new Map(offers.map((o) => [o.id, `${o.retailer.name} (${o.country})`]));
  for (const p of products) p.retailer = p.retailer ? (names.get(p.retailer) ?? null) : null;

  const alerts = await prisma.alert.findMany({
    where: {
      trackedProduct: { userId },
      createdAt: { gte: new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000) },
    },
    select: { createdAt: true },
  });
  const alertsToday = alerts.filter((a) => localDate(a.createdAt, timeZone) === date).length;
  return { timeZone, data: { date, products, alertsToday } };
}
