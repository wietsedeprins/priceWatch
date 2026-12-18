import { createPrismaClient, type PrismaClient } from "@pricewatch/database";
import { pino } from "pino";
import type { FastifyInstance } from "fastify";
import { buildApp, type RateLimitOptions } from "../../apps/api/src/app.js";
import type { CheckQueue } from "../../apps/api/src/services/checks.js";
import { createApiKey, createUser, login } from "../../apps/api/src/services/users.js";
import { DATABASE_URL } from "./setup.js";

export const prisma: PrismaClient = createPrismaClient({ databaseUrl: DATABASE_URL, poolMax: 10 });

/** Low scrypt cost keeps tests fast; production uses the default cost. */
export const FAST_HASH = { N: 2 ** 10 };
export const PASSWORD = "correct horse battery staple";

const TABLES = [
  "notification_logs",
  "alert_events",
  "alerts",
  "search_results",
  "search_runs",
  "search_sources",
  "price_observations",
  "product_offers",
  "retailer_domains",
  "retailers",
  "price_rules",
  "tracked_products",
  "product_identifiers",
  "products",
  "push_subscriptions",
  "notification_channels",
  "audit_logs",
  "sessions",
  "api_keys",
  "user_settings",
  "users",
  "system_settings",
  "outbox_events",
  "price_checks",
];

export async function resetDatabase(): Promise<void> {
  await prisma.$executeRawUnsafe(
    `TRUNCATE ${TABLES.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`,
  );
}

export async function makeApp(
  opts: { rateLimit?: RateLimitOptions | false; checkQueue?: CheckQueue } = {},
): Promise<FastifyInstance> {
  return buildApp({
    logger: pino({ level: "silent" }),
    checks: {},
    prisma,
    rateLimit: opts.rateLimit ?? false,
    ...(opts.checkQueue ? { checkQueue: opts.checkQueue } : {}),
  });
}

export interface TestUser {
  id: string;
  email: string;
  /** Session token (all scopes). */
  token: string;
  headers: { authorization: string };
}

let counter = 0;
export async function makeUser(prefix = "user"): Promise<TestUser> {
  counter += 1;
  const email = `${prefix}${counter}-${Date.now()}@example.test`;
  const user = await createUser(prisma, {
    email,
    password: PASSWORD,
    passwordHashParams: FAST_HASH,
  });
  const session = await login(prisma, { email, password: PASSWORD, ttlHours: 1 });
  if (!session) throw new Error("login failed in test setup");
  return {
    id: user.id,
    email,
    token: session.token,
    headers: { authorization: `Bearer ${session.token}` },
  };
}

export async function makeApiKey(user: TestUser, scopes: ("read" | "write" | "admin")[]) {
  const key = await createApiKey(
    prisma,
    { userId: user.id, actor: "test" },
    { name: "test", scopes },
  );
  return { ...key, headers: { authorization: `Bearer ${key.key}` } };
}

/** Seed a retailer + offers + observations for a catalogue product. */
export async function seedOffers(productId: string) {
  const retailer = await prisma.retailer.create({
    data: { name: "Shop BE", country: "BE", baseUrl: "https://shop.example.be" },
  });
  const nl = await prisma.retailer.create({
    data: { name: "Winkel NL", country: "NL", baseUrl: "https://winkel.example.nl" },
  });
  const cheap = await prisma.productOffer.create({
    data: {
      productId,
      retailerId: retailer.id,
      productUrl: "https://shop.example.be/p/1",
      productPrice: "189.99",
      shippingCost: "4.95",
      totalPrice: "194.94",
      country: "BE",
      inStock: true,
      verifiedAt: new Date(),
      matchScore: "100",
    },
  });
  const unknownShipping = await prisma.productOffer.create({
    data: {
      productId,
      retailerId: nl.id,
      productUrl: "https://winkel.example.nl/p/1",
      productPrice: "179.00",
      shippingCost: null,
      totalPrice: "179.00",
      country: "NL",
      inStock: false,
    },
  });
  await prisma.priceObservation.createMany({
    data: [
      {
        offerId: cheap.id,
        productPrice: "199.99",
        shippingCost: "4.95",
        totalPrice: "204.94",
        observedAt: new Date("2026-12-01T06:00:00Z"),
      },
      {
        offerId: cheap.id,
        productPrice: "189.99",
        shippingCost: "4.95",
        totalPrice: "194.94",
        observedAt: new Date("2026-12-10T06:00:00Z"),
      },
      {
        offerId: unknownShipping.id,
        productPrice: "179.00",
        shippingCost: null,
        totalPrice: "179.00",
        observedAt: new Date("2026-12-10T06:00:00Z"),
      },
    ],
  });
  return { retailer, cheap, unknownShipping };
}
