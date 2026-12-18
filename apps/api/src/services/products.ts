import {
  DEFAULT_PRODUCT_LIMIT,
  ConflictError,
  LimitExceededError,
  NotFoundError,
} from "@pricewatch/shared";
import type { Prisma, PrismaClient } from "@pricewatch/database";
import type { AuthContext } from "../auth/context.js";
import { writeAudit } from "../lib/audit.js";
import { priceStats } from "./checks.js";
import { decimalToString, iso } from "../lib/serialize.js";
import {
  CATALOGUE_FIELDS,
  type CreateProductInput,
  type ThresholdInput,
  type UpdateProductInput,
} from "../schemas/index.js";

type Actor = Pick<AuthContext, "userId" | "actor">;
type Tx = Prisma.TransactionClient;

// ---------------------------------------------------------------- DTO

const productInclude = {
  product: { include: { identifiers: { orderBy: { type: "asc" } } } },
  priceRules: { orderBy: { type: "asc" } },
} satisfies Prisma.TrackedProductInclude;

type TrackedWithProduct = Prisma.TrackedProductGetPayload<{ include: typeof productInclude }>;

export function toProductDto(t: TrackedWithProduct) {
  return {
    id: t.id,
    productId: t.productId,
    name: t.product.name,
    brand: t.product.brand,
    model: t.product.model,
    description: t.product.description,
    category: t.product.category,
    imageUrl: t.product.imageUrl,
    condition: t.product.condition,
    identifiers: t.product.identifiers.map((i) => ({
      type: i.type,
      value: i.value,
      country: i.country,
    })),
    active: t.active,
    frequency: t.frequency,
    countries: t.countries,
    rules: t.priceRules.map((r) => ({
      id: r.id,
      type: r.type,
      thresholdPrice: decimalToString(r.thresholdPrice),
      percentage: decimalToString(r.percentage),
      enabled: r.enabled,
      updatedAt: iso(r.updatedAt),
    })),
    addedAt: iso(t.addedAt),
    updatedAt: iso(t.updatedAt),
  };
}
export type ProductDto = ReturnType<typeof toProductDto>;

// ---------------------------------------------------------------- helpers

/** Serialise all product-limit decisions for one user (same key as the DB trigger). */
async function lockUserProducts(tx: Tx, userId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`tracked_products_limit:${userId}`}))`;
}

async function assertBelowLimit(tx: Tx, userId: string): Promise<void> {
  const [settings, active] = await Promise.all([
    tx.userSettings.findUnique({ where: { userId }, select: { productLimit: true } }),
    tx.trackedProduct.count({ where: { userId, active: true } }),
  ]);
  const limit = settings?.productLimit ?? DEFAULT_PRODUCT_LIMIT;
  if (active >= limit) {
    throw new LimitExceededError(
      `Maximaal ${limit} actieve producten. Deactiveer eerst een product.`,
      {
        limit,
        active,
      },
    );
  }
}

/** Load a tracked product of this user or throw 404 (never reveals other users' data). */
async function findOwned(
  db: Pick<Tx, "trackedProduct">,
  userId: string,
  id: string,
): Promise<TrackedWithProduct> {
  const tracked = await db.trackedProduct.findFirst({
    where: { id, userId },
    include: productInclude,
  });
  if (!tracked) throw new NotFoundError("Product niet gevonden");
  return tracked;
}

export async function getOwnedTrackedProduct(prisma: PrismaClient, userId: string, id: string) {
  return findOwned(prisma, userId, id);
}

// ---------------------------------------------------------------- create

export async function createProduct(
  prisma: PrismaClient,
  actor: Actor,
  input: CreateProductInput,
): Promise<ProductDto> {
  return prisma.$transaction(async (tx) => {
    await lockUserProducts(tx, actor.userId);
    await assertBelowLimit(tx, actor.userId);

    const identifiers: { type: "EAN" | "MPN"; value: string }[] = [];
    if (input.ean) identifiers.push({ type: "EAN", value: input.ean });
    if (input.mpn) identifiers.push({ type: "MPN", value: input.mpn });

    // Reuse a catalogue product that matches by identifier.
    const matches = identifiers.length
      ? await tx.productIdentifier.findMany({
          where: { OR: identifiers },
          select: { productId: true },
        })
      : [];
    const productIds = [...new Set(matches.map((m) => m.productId))];
    if (productIds.length > 1) {
      throw new ConflictError("EAN en MPN verwijzen naar verschillende producten");
    }

    let productId = productIds[0];
    if (productId) {
      const existing = await tx.trackedProduct.findUnique({
        where: { userId_productId: { userId: actor.userId, productId } },
        select: { id: true, active: true },
      });
      if (existing) {
        throw new ConflictError("Je volgt dit product al", {
          trackedProductId: existing.id,
          active: existing.active,
        });
      }
      // Add identifiers that the existing product does not have yet.
      await tx.productIdentifier.createMany({
        data: identifiers.map((i) => ({ ...i, productId: productId! })),
        skipDuplicates: true,
      });
    } else {
      const product = await tx.product.create({
        data: {
          name: input.name,
          brand: input.brand ?? null,
          model: input.model ?? null,
          description: input.description ?? null,
          category: input.category ?? null,
          imageUrl: input.imageUrl ?? null,
          condition: input.condition ?? "NEW",
          identifiers: { create: identifiers },
        },
      });
      productId = product.id;
    }

    const tracked = await tx.trackedProduct.create({
      data: {
        userId: actor.userId,
        productId,
        ...(input.countries ? { countries: input.countries } : {}),
        ...(input.frequency ? { frequency: input.frequency } : {}),
        ...(input.thresholdPrice
          ? {
              priceRules: {
                create: { type: "BELOW_THRESHOLD", thresholdPrice: input.thresholdPrice },
              },
            }
          : {}),
      },
      include: productInclude,
    });

    await writeAudit(tx, actor, {
      action: "product.create",
      entityType: "tracked_product",
      entityId: tracked.id,
      metadata: {
        productId,
        reusedCatalogueProduct: productIds.length === 1,
        thresholdPrice: input.thresholdPrice ?? null,
      },
    });
    return toProductDto(tracked);
  });
}

// ---------------------------------------------------------------- list / get

export async function listProducts(
  prisma: PrismaClient,
  userId: string,
  q: {
    active?: boolean;
    q?: string;
    country?: "BE" | "NL" | "DE" | "FR";
    skip: number;
    take: number;
  },
) {
  const where: Prisma.TrackedProductWhereInput = {
    userId,
    ...(q.active !== undefined ? { active: q.active } : {}),
    ...(q.country ? { countries: { has: q.country } } : {}),
    ...(q.q
      ? {
          product: {
            OR: [
              { name: { contains: q.q, mode: "insensitive" } },
              { brand: { contains: q.q, mode: "insensitive" } },
              { model: { contains: q.q, mode: "insensitive" } },
              { identifiers: { some: { value: q.q } } },
            ],
          },
        }
      : {}),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.trackedProduct.findMany({
      where,
      include: productInclude,
      orderBy: [{ addedAt: "desc" }, { id: "asc" }],
      skip: q.skip,
      take: q.take,
    }),
    prisma.trackedProduct.count({ where }),
  ]);
  return { rows: rows.map(toProductDto), total };
}

export async function getProduct(prisma: PrismaClient, userId: string, id: string) {
  const tracked = await findOwned(prisma, userId, id);
  const offerWhere: Prisma.ProductOfferWhereInput = {
    productId: tracked.productId,
    active: true,
    country: { in: tracked.countries },
  };
  const [bestOffer, bestVerifiedOffer, offerCount] = await Promise.all([
    prisma.productOffer.findFirst({
      where: offerWhere,
      orderBy: [{ totalPrice: "asc" }, { id: "asc" }],
      include: { retailer: { select: { id: true, name: true } } },
    }),
    // Cheapest offer that can be trusted: verified match, known shipping, not sold out,
    // in the product's condition (the same basis as price alerts).
    prisma.productOffer.findFirst({
      where: {
        ...offerWhere,
        verifiedAt: { not: null },
        shippingCost: { not: null },
        inStock: { not: false },
        condition: tracked.product.condition,
      },
      orderBy: [{ totalPrice: "asc" }, { id: "asc" }],
      include: { retailer: { select: { id: true, name: true } } },
    }),
    prisma.productOffer.count({ where: offerWhere }),
  ]);
  return {
    ...toProductDto(tracked),
    offerCount,
    /** Cheapest active offer, including unverified offers and unknown shipping. */
    bestOffer: bestOffer ? toOfferDto(bestOffer) : null,
    /** Cheapest verified offer with known shipping (use this to advise a purchase). */
    bestVerifiedOffer: bestVerifiedOffer ? toOfferDto(bestVerifiedOffer) : null,
    priceStats: await priceStats(prisma, tracked.id),
  };
}

// ---------------------------------------------------------------- update / deactivate

export async function updateProduct(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
  input: UpdateProductInput,
): Promise<ProductDto> {
  return prisma.$transaction(async (tx) => {
    await lockUserProducts(tx, actor.userId);
    const tracked = await findOwned(tx, actor.userId, id);

    const catalogueChanges: Prisma.ProductUpdateInput = {};
    for (const field of CATALOGUE_FIELDS) {
      if (input[field] !== undefined)
        (catalogueChanges as Record<string, unknown>)[field] = input[field];
    }

    if (Object.keys(catalogueChanges).length > 0) {
      // The catalogue is shared: only edit it when no other user tracks this product.
      const sharedWith = await tx.trackedProduct.count({
        where: { productId: tracked.productId, userId: { not: actor.userId } },
      });
      if (sharedWith > 0) {
        throw new ConflictError("Productgegevens worden gedeeld en kunnen niet gewijzigd worden");
      }
      await tx.product.update({ where: { id: tracked.productId }, data: catalogueChanges });
    }

    if (input.active === true && !tracked.active) await assertBelowLimit(tx, actor.userId);

    const updated = await tx.trackedProduct.update({
      where: { id: tracked.id },
      data: {
        ...(input.active !== undefined ? { active: input.active } : {}),
        ...(input.countries ? { countries: input.countries } : {}),
        ...(input.frequency ? { frequency: input.frequency } : {}),
      },
      include: productInclude,
    });

    await writeAudit(tx, actor, {
      action: "product.update",
      entityType: "tracked_product",
      entityId: tracked.id,
      metadata: { fields: Object.keys(input) },
    });
    return toProductDto(updated);
  });
}

export async function deactivateProduct(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
): Promise<ProductDto> {
  return prisma.$transaction(async (tx) => {
    const tracked = await findOwned(tx, actor.userId, id);
    if (!tracked.active) return toProductDto(tracked); // idempotent
    const updated = await tx.trackedProduct.update({
      where: { id: tracked.id },
      data: { active: false },
      include: productInclude,
    });
    await writeAudit(tx, actor, {
      action: "product.deactivate",
      entityType: "tracked_product",
      entityId: tracked.id,
    });
    return toProductDto(updated);
  });
}

// ---------------------------------------------------------------- price rules

export async function setPriceRule(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
  input: ThresholdInput,
) {
  return prisma.$transaction(async (tx) => {
    const tracked = await findOwned(tx, actor.userId, id);
    const values = {
      thresholdPrice: "thresholdPrice" in input ? input.thresholdPrice : null,
      percentage: "percentage" in input ? input.percentage : null,
      enabled: input.enabled,
    };
    const rule = await tx.priceRule.upsert({
      where: { trackedProductId_type: { trackedProductId: tracked.id, type: input.type } },
      create: { trackedProductId: tracked.id, type: input.type, ...values },
      update: values,
    });
    await writeAudit(tx, actor, {
      action: "price_rule.set",
      entityType: "price_rule",
      entityId: rule.id,
      metadata: {
        trackedProductId: tracked.id,
        type: rule.type,
        thresholdPrice: values.thresholdPrice,
        percentage: values.percentage,
        enabled: values.enabled,
      },
    });
    return {
      id: rule.id,
      type: rule.type,
      thresholdPrice: decimalToString(rule.thresholdPrice),
      percentage: decimalToString(rule.percentage),
      enabled: rule.enabled,
      updatedAt: iso(rule.updatedAt),
    };
  });
}

// ---------------------------------------------------------------- offers & history

type OfferWithRetailer = Prisma.ProductOfferGetPayload<{
  include: { retailer: { select: { id: true; name: true } } };
}>;

export function toOfferDto(o: OfferWithRetailer) {
  return {
    id: o.id,
    retailer: { id: o.retailer.id, name: o.retailer.name },
    url: o.productUrl,
    country: o.country,
    condition: o.condition,
    currency: o.currency,
    productPrice: decimalToString(o.productPrice),
    shippingCost: decimalToString(o.shippingCost),
    /** false = shipping UNKNOWN: totalPrice excludes shipping and is not alert-eligible. */
    shippingKnown: o.shippingCost !== null,
    totalPrice: decimalToString(o.totalPrice),
    inStock: o.inStock,
    matchScore: decimalToString(o.matchScore),
    verified: o.verifiedAt !== null,
    lastCheckedAt: iso(o.lastCheckedAt),
  };
}

export async function listOffers(
  prisma: PrismaClient,
  userId: string,
  id: string,
  q: {
    country?: "BE" | "NL" | "DE" | "FR";
    inStock?: boolean;
    active: boolean;
    condition?: "NEW" | "REFURBISHED" | "USED";
    skip: number;
    take: number;
  },
) {
  const tracked = await findOwned(prisma, userId, id);
  const where: Prisma.ProductOfferWhereInput = {
    productId: tracked.productId,
    active: q.active,
    ...(q.country ? { country: q.country } : {}),
    ...(q.inStock !== undefined ? { inStock: q.inStock } : {}),
    ...(q.condition ? { condition: q.condition } : {}),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.productOffer.findMany({
      where,
      include: { retailer: { select: { id: true, name: true } } },
      orderBy: [{ totalPrice: "asc" }, { id: "asc" }],
      skip: q.skip,
      take: q.take,
    }),
    prisma.productOffer.count({ where }),
  ]);
  return { rows: rows.map(toOfferDto), total };
}

export async function listHistory(
  prisma: PrismaClient,
  userId: string,
  id: string,
  q: {
    country?: "BE" | "NL" | "DE" | "FR";
    offerId?: string;
    from?: string;
    to?: string;
    skip: number;
    take: number;
  },
) {
  const tracked = await findOwned(prisma, userId, id);
  const where: Prisma.PriceObservationWhereInput = {
    offer: {
      productId: tracked.productId,
      ...(q.country ? { country: q.country } : {}),
    },
    ...(q.offerId ? { offerId: q.offerId } : {}),
    ...(q.from || q.to
      ? {
          observedAt: {
            ...(q.from ? { gte: new Date(q.from) } : {}),
            ...(q.to ? { lte: new Date(q.to) } : {}),
          },
        }
      : {}),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.priceObservation.findMany({
      where,
      include: {
        offer: {
          select: { id: true, country: true, retailer: { select: { id: true, name: true } } },
        },
      },
      orderBy: [{ observedAt: "desc" }, { id: "desc" }],
      skip: q.skip,
      take: q.take,
    }),
    prisma.priceObservation.count({ where }),
  ]);
  return {
    rows: rows.map((o) => ({
      id: o.id.toString(),
      offerId: o.offerId,
      retailer: o.offer.retailer,
      country: o.offer.country,
      currency: o.currency,
      productPrice: decimalToString(o.productPrice),
      shippingCost: decimalToString(o.shippingCost),
      shippingKnown: o.shippingCost !== null,
      totalPrice: decimalToString(o.totalPrice),
      inStock: o.inStock,
      observedAt: iso(o.observedAt),
    })),
    total,
  };
}
