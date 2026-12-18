import { Prisma, type PrismaClient } from "@pricewatch/database";
import { isAllowedPushEndpoint, type PushSubscriptionInput } from "@pricewatch/notifications";
import {
  ConflictError,
  LimitExceededError,
  NotFoundError,
  OUTBOX_EVENTS,
  ValidationError,
} from "@pricewatch/shared";
import type { AuthContext } from "../auth/context.js";
import { writeAudit } from "../lib/audit.js";
import { iso } from "../lib/serialize.js";

type Actor = Pick<AuthContext, "userId" | "actor">;

export const MAX_EMAIL_CHANNELS = 5;
export const MAX_PUSH_SUBSCRIPTIONS = 20;
/** Destination of the single Web Push channel of a user (devices are subscriptions). */
export const WEB_PUSH_DESTINATION = "web-push";

type ChannelRow = Prisma.NotificationChannelGetPayload<object>;

function toChannelDto(c: ChannelRow, devices?: number) {
  return {
    id: c.id,
    type: c.type,
    destination: c.destination,
    enabled: c.enabled,
    createdAt: iso(c.createdAt),
    ...(c.type === "WEB_PUSH" ? { devices: devices ?? 0 } : {}),
  };
}

async function findOwnedChannel(
  prisma: Pick<PrismaClient, "notificationChannel">,
  userId: string,
  id: string,
) {
  const channel = await prisma.notificationChannel.findFirst({ where: { id, userId } });
  if (!channel) throw new NotFoundError("Meldingskanaal niet gevonden");
  return channel;
}

export async function listChannels(prisma: PrismaClient, userId: string) {
  const [channels, devices] = await Promise.all([
    prisma.notificationChannel.findMany({
      where: { userId },
      orderBy: [{ type: "asc" }, { createdAt: "asc" }],
    }),
    prisma.pushSubscription.count({ where: { userId, active: true } }),
  ]);
  return channels.map((c) => toChannelDto(c, devices));
}

export async function createEmailChannel(
  prisma: PrismaClient,
  actor: Actor,
  input: { destination: string; enabled: boolean },
) {
  return prisma.$transaction(async (tx) => {
    const count = await tx.notificationChannel.count({
      where: { userId: actor.userId, type: "EMAIL" },
    });
    if (count >= MAX_EMAIL_CHANNELS) {
      throw new LimitExceededError(`Maximaal ${MAX_EMAIL_CHANNELS} e-mailadressen`);
    }
    try {
      const channel = await tx.notificationChannel.create({
        data: {
          userId: actor.userId,
          type: "EMAIL",
          destination: input.destination,
          enabled: input.enabled,
        },
      });
      await writeAudit(tx, actor, {
        action: "notification_channel.create",
        entityType: "notification_channel",
        entityId: channel.id,
        metadata: { type: "EMAIL" },
      });
      return toChannelDto(channel);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new ConflictError("Dit e-mailadres is al ingesteld");
      }
      throw err;
    }
  });
}

export async function updateChannel(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
  input: { enabled: boolean },
) {
  return prisma.$transaction(async (tx) => {
    await findOwnedChannel(tx, actor.userId, id);
    const channel = await tx.notificationChannel.update({ where: { id }, data: input });
    await writeAudit(tx, actor, {
      action: "notification_channel.update",
      entityType: "notification_channel",
      entityId: id,
      metadata: input,
    });
    return toChannelDto(channel);
  });
}

export async function deleteChannel(prisma: PrismaClient, actor: Actor, id: string) {
  await prisma.$transaction(async (tx) => {
    const channel = await findOwnedChannel(tx, actor.userId, id);
    await tx.notificationChannel.delete({ where: { id } });
    // Removing the push channel also removes every device subscription.
    if (channel.type === "WEB_PUSH") {
      await tx.pushSubscription.deleteMany({ where: { userId: actor.userId } });
    }
    await writeAudit(tx, actor, {
      action: "notification_channel.delete",
      entityType: "notification_channel",
      entityId: id,
      metadata: { type: channel.type },
    });
  });
}

/**
 * Register (or refresh) this browser's push subscription. Only endpoints of known push
 * services are accepted: the worker sends requests to them (SSRF protection). An endpoint
 * registered by another user moves to this user: only the browser that holds the
 * subscription keys can present them.
 */
export async function subscribePush(
  prisma: PrismaClient,
  actor: Actor,
  input: PushSubscriptionInput,
  opts: { allowedHosts: readonly string[]; userAgent?: string | undefined },
) {
  if (!isAllowedPushEndpoint(input.endpoint, opts.allowedHosts)) {
    throw new ValidationError("Push-endpoint niet toegestaan");
  }
  const expiresAt = input.expirationTime ? new Date(input.expirationTime) : null;
  return prisma.$transaction(async (tx) => {
    const existing = await tx.pushSubscription.findUnique({ where: { endpoint: input.endpoint } });
    if (!existing || existing.userId !== actor.userId) {
      const count = await tx.pushSubscription.count({ where: { userId: actor.userId } });
      if (count >= MAX_PUSH_SUBSCRIPTIONS) {
        throw new LimitExceededError(`Maximaal ${MAX_PUSH_SUBSCRIPTIONS} toestellen`);
      }
    }
    const data = {
      userId: actor.userId,
      p256dh: input.keys.p256dh,
      auth: input.keys.auth,
      expiresAt,
      active: true,
      failureCount: 0,
      userAgent: opts.userAgent?.slice(0, 300) ?? null,
    };
    const sub = await tx.pushSubscription.upsert({
      where: { endpoint: input.endpoint },
      create: { endpoint: input.endpoint, ...data },
      update: data,
    });
    await tx.notificationChannel.upsert({
      where: {
        userId_type_destination: {
          userId: actor.userId,
          type: "WEB_PUSH",
          destination: WEB_PUSH_DESTINATION,
        },
      },
      create: { userId: actor.userId, type: "WEB_PUSH", destination: WEB_PUSH_DESTINATION },
      update: {},
    });
    await writeAudit(tx, actor, {
      action: existing ? "push_subscription.refresh" : "push_subscription.create",
      entityType: "push_subscription",
      entityId: sub.id,
      ...(existing && existing.userId !== actor.userId
        ? { metadata: { movedFromOtherUser: true } }
        : {}),
    });
    return { id: sub.id, created: !existing };
  });
}

export async function unsubscribePush(prisma: PrismaClient, actor: Actor, endpoint: string) {
  await prisma.$transaction(async (tx) => {
    const sub = await tx.pushSubscription.findFirst({ where: { endpoint, userId: actor.userId } });
    if (!sub) throw new NotFoundError("Pushabonnement niet gevonden");
    await tx.pushSubscription.delete({ where: { id: sub.id } });
    await writeAudit(tx, actor, {
      action: "push_subscription.delete",
      entityType: "push_subscription",
      entityId: sub.id,
    });
  });
}

/** Devices of the user; endpoints are shown shortened and keys never leave the server. */
export async function listPushSubscriptions(prisma: PrismaClient, userId: string) {
  const subs = await prisma.pushSubscription.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
  });
  return subs.map((s) => ({
    id: s.id,
    service: new URL(s.endpoint).hostname,
    userAgent: s.userAgent,
    active: s.active,
    failureCount: s.failureCount,
    lastSuccessAt: iso(s.lastSuccessAt),
    expiresAt: iso(s.expiresAt),
    createdAt: iso(s.createdAt),
  }));
}

/** Queue a test notification (deduplicated per minute) through the transactional outbox. */
export async function requestTestNotification(
  prisma: PrismaClient,
  actor: Actor,
  input: { channelId?: string | undefined },
  now = new Date(),
) {
  return prisma.$transaction(async (tx) => {
    if (input.channelId) await findOwnedChannel(tx, actor.userId, input.channelId);
    const enabled = await tx.notificationChannel.count({
      where: {
        userId: actor.userId,
        enabled: true,
        ...(input.channelId ? { id: input.channelId } : {}),
      },
    });
    if (enabled === 0) throw new ConflictError("Geen actief meldingskanaal");
    const minute = Math.floor(now.getTime() / 60_000);
    const dedupeKey = `test_${actor.userId}_${input.channelId ?? "all"}_${minute}`;
    const created = await tx.outboxEvent.createMany({
      data: [
        {
          eventType: OUTBOX_EVENTS.test,
          aggregateId: actor.userId,
          dedupeKey,
          payload: {
            userId: actor.userId,
            ...(input.channelId ? { channelId: input.channelId } : {}),
          },
        },
      ],
      skipDuplicates: true,
    });
    if (created.count === 1) {
      await writeAudit(tx, actor, {
        action: "notification.test",
        entityType: "notification_channel",
        entityId: input.channelId ?? null,
      });
    }
    return { queued: created.count === 1 };
  });
}

export async function listDeliveryLogs(
  prisma: PrismaClient,
  userId: string,
  q: {
    kind?: string | undefined;
    status?: string | undefined;
    alertId?: string | undefined;
    skip: number;
    take: number;
  },
) {
  const where: Prisma.NotificationLogWhereInput = {
    channel: { userId },
    ...(q.kind ? { kind: q.kind as Prisma.NotificationLogWhereInput["kind"] } : {}),
    ...(q.status ? { status: q.status as Prisma.NotificationLogWhereInput["status"] } : {}),
    ...(q.alertId ? { alertId: q.alertId } : {}),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.notificationLog.findMany({
      where,
      include: { channel: { select: { type: true, destination: true } } },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      skip: q.skip,
      take: q.take,
    }),
    prisma.notificationLog.count({ where }),
  ]);
  return {
    rows: rows.map((l) => ({
      id: l.id,
      kind: l.kind,
      alertId: l.alertId,
      channel: { id: l.channelId, type: l.channel.type, destination: l.channel.destination },
      pushSubscriptionId: l.pushSubscriptionId,
      status: l.status,
      attempts: l.attempts,
      errorMessage: l.errorMessage,
      lastAttemptAt: iso(l.lastAttemptAt),
      sentAt: iso(l.sentAt),
      createdAt: iso(l.createdAt),
    })),
    total,
  };
}
