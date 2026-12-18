import type { Prisma, PrismaClient } from "@pricewatch/database";
import { paginated, toSkipTake } from "@pricewatch/shared";
import type { FastifyInstance } from "fastify";
import { requireAuth } from "../auth/context.js";
import { decimalToString, iso } from "../lib/serialize.js";
import { alertsQuery, uuidParam } from "../schemas/index.js";
import { writeAudit } from "../lib/audit.js";
import { NotFoundError } from "@pricewatch/shared";

export async function alertRoutes(
  app: FastifyInstance,
  opts: { prisma: PrismaClient },
): Promise<void> {
  const { prisma } = opts;

  app.get("/api/alerts", async (request) => {
    const { userId } = requireAuth(request);
    const q = alertsQuery.parse(request.query);
    const where: Prisma.AlertWhereInput = {
      trackedProduct: { userId },
      ...(q.status ? { status: q.status } : {}),
      ...(q.productId ? { trackedProductId: q.productId } : {}),
      ...(q.active === true ? { resolvedAt: null } : {}),
      ...(q.active === false ? { resolvedAt: { not: null } } : {}),
    };
    const [rows, total] = await prisma.$transaction([
      prisma.alert.findMany({
        where,
        include: {
          trackedProduct: {
            select: { id: true, product: { select: { name: true, model: true } } },
          },
          offer: {
            select: {
              id: true,
              productUrl: true,
              country: true,
              retailer: { select: { name: true } },
            },
          },
        },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        ...toSkipTake(q),
      }),
      prisma.alert.count({ where }),
    ]);
    return paginated(
      rows.map((a) => ({
        id: a.id,
        productId: a.trackedProduct.id,
        productName: a.trackedProduct.product.name,
        productModel: a.trackedProduct.product.model,
        ruleType: a.ruleType,
        status: a.status,
        observedPrice: decimalToString(a.observedPrice),
        thresholdPrice: decimalToString(a.thresholdPrice),
        offer: a.offer
          ? {
              id: a.offer.id,
              url: a.offer.productUrl,
              country: a.offer.country,
              retailer: a.offer.retailer.name,
            }
          : null,
        createdAt: iso(a.createdAt),
        resolvedAt: iso(a.resolvedAt),
      })),
      total,
      q,
    );
  });

  /** Mark an alert as handled (it no longer counts as active). Idempotent. */
  app.post("/api/alerts/:id/resolve", async (request) => {
    const auth = requireAuth(request);
    const { id } = uuidParam.parse(request.params);
    return prisma.$transaction(async (tx) => {
      const alert = await tx.alert.findFirst({
        where: { id, trackedProduct: { userId: auth.userId } },
        select: { id: true, resolvedAt: true },
      });
      if (!alert) throw new NotFoundError("Alert niet gevonden");
      if (alert.resolvedAt) return { id: alert.id, resolvedAt: alert.resolvedAt.toISOString() };
      const updated = await tx.alert.update({
        where: { id: alert.id },
        data: { resolvedAt: new Date(), status: "RESOLVED" },
      });
      await tx.alertEvent.create({
        data: { alertId: alert.id, eventType: "RESOLVED", payload: { actor: auth.actor } },
      });
      await writeAudit(tx, auth, {
        action: "alert.resolve",
        entityType: "Alert",
        entityId: alert.id,
      });
      return { id: updated.id, resolvedAt: iso(updated.resolvedAt) };
    });
  });
}
