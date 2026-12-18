import type { PrismaClient } from "@pricewatch/database";
import { pushSubscriptionSchema } from "@pricewatch/notifications";
import { paginated, ServiceUnavailableError, toSkipTake } from "@pricewatch/shared";
import type { FastifyInstance } from "fastify";
import { requireAuth } from "../auth/context.js";
import {
  createChannelBody,
  notificationLogsQuery,
  testNotificationBody,
  unsubscribeBody,
  updateChannelBody,
  uuidParam,
} from "../schemas/index.js";
import {
  createEmailChannel,
  deleteChannel,
  listChannels,
  listDeliveryLogs,
  listPushSubscriptions,
  requestTestNotification,
  subscribePush,
  unsubscribePush,
  updateChannel,
} from "../services/notifications.js";

export interface PushOptions {
  /** VAPID public key (the private key never reaches the API). Null: push disabled. */
  vapidPublicKey: string | null;
  allowedHosts: readonly string[];
}

export async function notificationRoutes(
  app: FastifyInstance,
  opts: { prisma: PrismaClient; push: PushOptions },
): Promise<void> {
  const { prisma, push } = opts;

  app.get("/api/notifications/channels", async (request) =>
    listChannels(prisma, requireAuth(request).userId),
  );

  app.post("/api/notifications/channels", async (request, reply) => {
    const body = createChannelBody.parse(request.body);
    return reply.status(201).send(await createEmailChannel(prisma, requireAuth(request), body));
  });

  app.patch("/api/notifications/channels/:id", async (request) => {
    const { id } = uuidParam.parse(request.params);
    const body = updateChannelBody.parse(request.body);
    return updateChannel(prisma, requireAuth(request), id, body);
  });

  app.delete("/api/notifications/channels/:id", async (request, reply) => {
    const { id } = uuidParam.parse(request.params);
    await deleteChannel(prisma, requireAuth(request), id);
    return reply.status(204).send();
  });

  app.post("/api/notifications/test", async (request, reply) => {
    const body = testNotificationBody.parse(request.body ?? {});
    return reply
      .status(202)
      .send(await requestTestNotification(prisma, requireAuth(request), body));
  });

  app.get("/api/notifications/logs", async (request) => {
    const q = notificationLogsQuery.parse(request.query);
    const { rows, total } = await listDeliveryLogs(prisma, requireAuth(request).userId, {
      ...q,
      ...toSkipTake(q),
    });
    return paginated(rows, total, q);
  });

  /** Public half of the VAPID key pair, needed by the browser to subscribe. */
  app.get("/api/push/vapid-public-key", async (request) => {
    requireAuth(request);
    if (!push.vapidPublicKey)
      throw new ServiceUnavailableError("Pushmeldingen zijn niet geconfigureerd");
    return { publicKey: push.vapidPublicKey };
  });

  app.get("/api/push/subscriptions", async (request) =>
    listPushSubscriptions(prisma, requireAuth(request).userId),
  );

  app.post("/api/push/subscriptions", async (request, reply) => {
    if (!push.vapidPublicKey)
      throw new ServiceUnavailableError("Pushmeldingen zijn niet geconfigureerd");
    const body = pushSubscriptionSchema.parse(request.body);
    const userAgent = request.headers["user-agent"];
    const result = await subscribePush(prisma, requireAuth(request), body, {
      allowedHosts: push.allowedHosts,
      userAgent,
    });
    return reply.status(result.created ? 201 : 200).send(result);
  });

  app.delete("/api/push/subscriptions", async (request, reply) => {
    const { endpoint } = unsubscribeBody.parse(request.body);
    await unsubscribePush(prisma, requireAuth(request), endpoint);
    return reply.status(204).send();
  });
}
