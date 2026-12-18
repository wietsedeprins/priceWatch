import type { PrismaClient } from "@pricewatch/database";
import { paginated, toSkipTake } from "@pricewatch/shared";
import type { FastifyInstance } from "fastify";
import { requireAuth } from "../auth/context.js";
import {
  checksQuery,
  createProductBody,
  historyQuery,
  listProductsQuery,
  offersQuery,
  thresholdRequest,
  updateProductBody,
  uuidParam,
} from "../schemas/index.js";
import {
  listChecks,
  requestAllChecks,
  requestProductCheck,
  type CheckQueue,
} from "../services/checks.js";
import {
  createProduct,
  deactivateProduct,
  getProduct,
  listHistory,
  listOffers,
  listProducts,
  setPriceRule,
  updateProduct,
} from "../services/products.js";

export async function productRoutes(
  app: FastifyInstance,
  opts: { prisma: PrismaClient; checkQueue?: CheckQueue },
): Promise<void> {
  const { prisma, checkQueue } = opts;

  app.post("/api/products", async (request, reply) => {
    const body = createProductBody.parse(request.body);
    const product = await createProduct(prisma, requireAuth(request), body);
    return reply.status(201).send(product);
  });

  app.get("/api/products", async (request) => {
    const q = listProductsQuery.parse(request.query);
    const { rows, total } = await listProducts(prisma, requireAuth(request).userId, {
      ...q,
      ...toSkipTake(q),
    });
    return paginated(rows, total, q);
  });

  app.get("/api/products/:id", async (request) => {
    const { id } = uuidParam.parse(request.params);
    return getProduct(prisma, requireAuth(request).userId, id);
  });

  app.patch("/api/products/:id", async (request) => {
    const { id } = uuidParam.parse(request.params);
    const body = updateProductBody.parse(request.body);
    return updateProduct(prisma, requireAuth(request), id, body);
  });

  /** Deactivates (soft delete): history is kept, the product can be re-activated via PATCH. */
  app.delete("/api/products/:id", async (request) => {
    const { id } = uuidParam.parse(request.params);
    return deactivateProduct(prisma, requireAuth(request), id);
  });

  app.post("/api/products/:id/threshold", async (request) => {
    const { id } = uuidParam.parse(request.params);
    const body = thresholdRequest.parse(request.body);
    return setPriceRule(prisma, requireAuth(request), id, body);
  });

  app.get("/api/products/:id/history", async (request) => {
    const { id } = uuidParam.parse(request.params);
    const q = historyQuery.parse(request.query);
    const { rows, total } = await listHistory(prisma, requireAuth(request).userId, id, {
      ...q,
      ...toSkipTake(q),
    });
    return paginated(rows, total, q);
  });

  app.get("/api/products/:id/offers", async (request) => {
    const { id } = uuidParam.parse(request.params);
    const q = offersQuery.parse(request.query);
    const { rows, total } = await listOffers(prisma, requireAuth(request).userId, id, {
      ...q,
      ...toSkipTake(q),
    });
    return paginated(rows, total, q);
  });

  /** "Controleer nu": queue a manual price check (deduplicated per minute). */
  app.post("/api/products/:id/check", async (request, reply) => {
    const { id } = uuidParam.parse(request.params);
    const result = await requestProductCheck(prisma, checkQueue, requireAuth(request), id);
    return reply.status(202).send(result);
  });

  /** Manual price check of every active product of the user. */
  app.post("/api/checks", async (request, reply) => {
    const result = await requestAllChecks(prisma, checkQueue, requireAuth(request));
    return reply.status(202).send(result);
  });

  /** Price check log of a product (daily and manual), newest first. */
  app.get("/api/products/:id/checks", async (request) => {
    const { id } = uuidParam.parse(request.params);
    const q = checksQuery.parse(request.query);
    const { rows, total } = await listChecks(
      prisma,
      requireAuth(request).userId,
      id,
      toSkipTake(q),
    );
    return paginated(rows, total, q);
  });
}
