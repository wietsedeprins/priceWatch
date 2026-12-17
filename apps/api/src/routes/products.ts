import type { PrismaClient } from "@pricewatch/database";
import { paginated, toSkipTake } from "@pricewatch/shared";
import type { FastifyInstance } from "fastify";
import { requireAuth } from "../auth/context.js";
import {
  createProductBody,
  historyQuery,
  listProductsQuery,
  offersQuery,
  thresholdRequest,
  updateProductBody,
  uuidParam,
} from "../schemas/index.js";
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
  opts: { prisma: PrismaClient },
): Promise<void> {
  const { prisma } = opts;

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
}
