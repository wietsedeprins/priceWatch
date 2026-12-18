import type { PrismaClient } from "@pricewatch/database";
import { ForbiddenError, type HealthCheck } from "@pricewatch/shared";
import type { FastifyInstance } from "fastify";
import { requireAuth } from "../auth/context.js";
import { writeAudit } from "../lib/audit.js";
import { iso } from "../lib/serialize.js";
import {
  priceSeriesQuery,
  savingsQuery,
  searchSourcesQuery,
  searchStatusQuery,
  updateSearchSourceBody,
  uuidParam,
} from "../schemas/index.js";
import {
  listSearchSources,
  priceSeries,
  savingsReport,
  searchStatus,
  setSearchSourceEnabled,
  systemStatus,
  type QueueStats,
} from "../services/insights.js";

export interface InsightRouteOptions {
  prisma: PrismaClient;
  checks: Record<string, HealthCheck>;
  version: string;
  queueStats?: QueueStats;
}

/** Dashboard and MCP read models: charts, savings, search sources/status, system status. */
export async function insightRoutes(
  app: FastifyInstance,
  opts: InsightRouteOptions,
): Promise<void> {
  const { prisma } = opts;

  app.get("/api/products/:id/price-series", async (request) => {
    const { id } = uuidParam.parse(request.params);
    const q = priceSeriesQuery.parse(request.query);
    return priceSeries(prisma, requireAuth(request).userId, id, q);
  });

  app.get("/api/reports/savings", async (request) => {
    return savingsReport(prisma, requireAuth(request).userId, savingsQuery.parse(request.query));
  });

  app.get("/api/search-sources", async (request) => {
    const q = searchSourcesQuery.parse(request.query);
    return { data: await listSearchSources(prisma, requireAuth(request).userId, q) };
  });

  // Search sources are shared by all users: only administrators (role ADMIN and the admin
  // scope) may switch them on or off.
  app.patch("/api/search-sources/:id", { config: { scope: "admin" } }, async (request) => {
    const auth = requireAuth(request);
    const user = await prisma.user.findUnique({
      where: { id: auth.userId },
      select: { role: true },
    });
    if (user?.role !== "ADMIN")
      throw new ForbiddenError("Alleen beheerders kunnen zoekbronnen wijzigen");
    const { id } = uuidParam.parse(request.params);
    const { enabled } = updateSearchSourceBody.parse(request.body);
    const source = await setSearchSourceEnabled(prisma, id, enabled);
    await writeAudit(prisma, auth, {
      action: enabled ? "search_source.enable" : "search_source.disable",
      entityType: "SearchSource",
      entityId: source.id,
    });
    return {
      id: source.id,
      name: source.name,
      enabled: source.enabled,
      createdAt: iso(source.createdAt),
    };
  });

  app.get("/api/search-status", async (request) => {
    return searchStatus(
      prisma,
      requireAuth(request).userId,
      searchStatusQuery.parse(request.query),
    );
  });

  app.get("/api/system/status", async (request) => {
    return systemStatus(prisma, requireAuth(request).userId, {
      checks: opts.checks,
      version: opts.version,
      ...(opts.queueStats ? { queueStats: opts.queueStats } : {}),
    });
  });
}
