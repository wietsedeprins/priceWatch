import type { PrismaClient } from "@pricewatch/database";
import { DEFAULT_PRODUCT_LIMIT } from "@pricewatch/shared";
import type { FastifyInstance } from "fastify";
import { requireAuth } from "../auth/context.js";
import { writeAudit } from "../lib/audit.js";
import { updateSettingsBody } from "../schemas/index.js";

async function loadSettings(prisma: Pick<PrismaClient, "user" | "trackedProduct">, userId: string) {
  const [user, activeProducts] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { settings: true } }),
    prisma.trackedProduct.count({ where: { userId, active: true } }),
  ]);
  const s = user.settings;
  return {
    name: user.name,
    email: user.email,
    timezone: s?.timezone ?? "Europe/Brussels",
    locale: s?.locale ?? "nl-BE",
    currency: s?.currency ?? "EUR",
    dailyCheckTime: s?.dailyCheckTime ?? "07:00",
    dailyReport: s?.dailyReport ?? false,
    productLimit: s?.productLimit ?? DEFAULT_PRODUCT_LIMIT,
    activeProducts,
  };
}

export async function settingsRoutes(
  app: FastifyInstance,
  opts: { prisma: PrismaClient },
): Promise<void> {
  const { prisma } = opts;

  app.get("/api/settings", async (request) => loadSettings(prisma, requireAuth(request).userId));

  /** productLimit is deliberately not user-editable. */
  app.patch("/api/settings", async (request) => {
    const auth = requireAuth(request);
    const { name, ...settings } = updateSettingsBody.parse(request.body);
    return prisma.$transaction(async (tx) => {
      if (name !== undefined) await tx.user.update({ where: { id: auth.userId }, data: { name } });
      if (Object.keys(settings).length > 0) {
        await tx.userSettings.upsert({
          where: { userId: auth.userId },
          create: { userId: auth.userId, ...settings },
          update: settings,
        });
      }
      await writeAudit(tx, auth, {
        action: "settings.update",
        entityType: "user_settings",
        entityId: auth.userId,
        metadata: { fields: [...Object.keys(settings), ...(name !== undefined ? ["name"] : [])] },
      });
      return loadSettings(tx, auth.userId);
    });
  });
}
