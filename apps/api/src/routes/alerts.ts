import type { Prisma, PrismaClient } from "@pricewatch/database";
import { paginated, toSkipTake } from "@pricewatch/shared";
import type { FastifyInstance } from "fastify";
import { requireAuth } from "../auth/context.js";
import { decimalToString, iso } from "../lib/serialize.js";
import { alertsQuery } from "../schemas/index.js";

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
}
