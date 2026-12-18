import { execFileSync } from "node:child_process";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "./helpers.js";
import { DATABASE_URL, ROOT } from "./setup.js";

const EXPECTED_TABLES = [
  "alert_events",
  "alerts",
  "api_keys",
  "audit_logs",
  "notification_channels",
  "notification_logs",
  "outbox_events",
  "price_checks",
  "price_observations",
  "price_rules",
  "product_identifiers",
  "product_offers",
  "products",
  "push_subscriptions",
  "retailer_domains",
  "retailers",
  "search_results",
  "search_runs",
  "search_sources",
  "sessions",
  "system_settings",
  "tracked_products",
  "user_settings",
  "users",
];

beforeEach(resetDatabase);
afterAll(() => prisma.$disconnect());

async function makeUserRow(limit = 25) {
  return prisma.user.create({
    data: {
      email: `m${Math.random()}@example.test`,
      settings: { create: { productLimit: limit } },
    },
  });
}

async function makeProductRow() {
  return prisma.product.create({ data: { name: `P ${Math.random()}` } });
}

describe("migrations", () => {
  it("create every table of the data model", async () => {
    const rows = await prisma.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name <> '_prisma_migrations' ORDER BY table_name`;
    expect(rows.map((r) => r.table_name)).toEqual(EXPECTED_TABLES);
  });

  it("are in sync with schema.prisma (no drift)", () => {
    const run = () =>
      execFileSync(
        "pnpm",
        [
          "exec",
          "prisma",
          "migrate",
          "diff",
          "--from-config-datasource",
          "--to-schema",
          "prisma/schema.prisma",
          "--exit-code",
        ],
        {
          cwd: path.join(ROOT, "packages/database"),
          env: { ...process.env, DATABASE_URL },
          stdio: "pipe",
        },
      );
    // --exit-code: 0 = no difference, 2 = difference.
    expect(run).not.toThrow();
  });

  it("use money columns with exact decimals", async () => {
    const user = await makeUserRow();
    const product = await makeProductRow();
    const tracked = await prisma.trackedProduct.create({
      data: { userId: user.id, productId: product.id },
    });
    const rule = await prisma.priceRule.create({
      data: { trackedProductId: tracked.id, type: "BELOW_THRESHOLD", thresholdPrice: "0.30" },
    });
    expect(rule.thresholdPrice?.toFixed(2)).toBe("0.30");
    expect(rule.thresholdPrice?.plus("0.1").plus("0.2").toFixed(2)).toBe("0.60");
  });
});

describe("database constraints", () => {
  it("reject a price rule whose value does not match its type", async () => {
    const user = await makeUserRow();
    const product = await makeProductRow();
    const tracked = await prisma.trackedProduct.create({
      data: { userId: user.id, productId: product.id },
    });
    await expect(
      prisma.priceRule.create({ data: { trackedProductId: tracked.id, type: "BELOW_THRESHOLD" } }),
    ).rejects.toThrow();
    await expect(
      prisma.priceRule.create({
        data: { trackedProductId: tracked.id, type: "PERCENTAGE_DROP", percentage: "150" },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.priceRule.create({
        data: { trackedProductId: tracked.id, type: "NEW_OFFER", thresholdPrice: "10" },
      }),
    ).rejects.toThrow();
  });

  it("allow only one rule per type per tracked product", async () => {
    const user = await makeUserRow();
    const product = await makeProductRow();
    const tracked = await prisma.trackedProduct.create({
      data: { userId: user.id, productId: product.id },
    });
    await prisma.priceRule.create({ data: { trackedProductId: tracked.id, type: "NEW_OFFER" } });
    await expect(
      prisma.priceRule.create({ data: { trackedProductId: tracked.id, type: "NEW_OFFER" } }),
    ).rejects.toThrow();
  });

  it("reject negative prices on offers", async () => {
    const product = await makeProductRow();
    const retailer = await prisma.retailer.create({
      data: { name: "R", baseUrl: "https://r.example" },
    });
    await expect(
      prisma.productOffer.create({
        data: {
          productId: product.id,
          retailerId: retailer.id,
          productUrl: "https://r.example/1",
          productPrice: "-1",
          totalPrice: "0",
          country: "BE",
        },
      }),
    ).rejects.toThrow();
  });

  it("enforce globally unique product identifiers", async () => {
    const a = await makeProductRow();
    const b = await makeProductRow();
    await prisma.productIdentifier.create({
      data: { productId: a.id, type: "EAN", value: "4006381333931" },
    });
    await expect(
      prisma.productIdentifier.create({
        data: { productId: b.id, type: "EAN", value: "4006381333931" },
      }),
    ).rejects.toThrow();
  });

  it("make notification deliveries unique per delivery key", async () => {
    const user = await makeUserRow();
    const product = await makeProductRow();
    const tracked = await prisma.trackedProduct.create({
      data: { userId: user.id, productId: product.id },
    });
    const alert = await prisma.alert.create({
      data: {
        trackedProductId: tracked.id,
        ruleType: "BELOW_THRESHOLD",
        observedPrice: "10",
        dedupeKey: "k1",
      },
    });
    const channel = await prisma.notificationChannel.create({
      data: { userId: user.id, type: "EMAIL", destination: "a@example.test" },
    });
    const delivery = {
      alertId: alert.id,
      channelId: channel.id,
      deliveryKey: `alert_${alert.id}_x`,
    };
    await prisma.notificationLog.create({ data: delivery });
    await expect(prisma.notificationLog.create({ data: delivery })).rejects.toThrow();
    // A sent delivery needs a send time; a price-alert delivery needs its alert.
    await expect(
      prisma.notificationLog.create({
        data: { ...delivery, deliveryKey: "k-sent", status: "SENT" },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.notificationLog.create({
        data: { channelId: channel.id, deliveryKey: "k-orphan", kind: "PRICE_ALERT" },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.alert.create({
        data: {
          trackedProductId: tracked.id,
          ruleType: "BELOW_THRESHOLD",
          observedPrice: "10",
          dedupeKey: "k1",
        },
      }),
    ).rejects.toThrow();
  });

  it("cascade user deletion to personal data", async () => {
    const user = await makeUserRow();
    const product = await makeProductRow();
    await prisma.trackedProduct.create({ data: { userId: user.id, productId: product.id } });
    await prisma.user.delete({ where: { id: user.id } });
    expect(await prisma.trackedProduct.count()).toBe(0);
    expect(await prisma.userSettings.count()).toBe(0);
    expect(await prisma.product.count()).toBe(1); // catalogue is kept
  });
});

describe("active product limit trigger", () => {
  it("blocks inserts beyond the user's limit, even without the API", async () => {
    const user = await makeUserRow(2);
    for (let i = 0; i < 2; i++) {
      const p = await makeProductRow();
      await prisma.trackedProduct.create({ data: { userId: user.id, productId: p.id } });
    }
    const extra = await makeProductRow();
    await expect(
      prisma.trackedProduct.create({ data: { userId: user.id, productId: extra.id } }),
    ).rejects.toThrow(/PRODUCT_LIMIT_EXCEEDED/);
    // Inactive rows do not count and may always be inserted.
    await prisma.trackedProduct.create({
      data: { userId: user.id, productId: extra.id, active: false },
    });
  });

  it("blocks re-activation beyond the limit and allows it after freeing a slot", async () => {
    const user = await makeUserRow(1);
    const p1 = await makeProductRow();
    const p2 = await makeProductRow();
    const t1 = await prisma.trackedProduct.create({ data: { userId: user.id, productId: p1.id } });
    const t2 = await prisma.trackedProduct.create({
      data: { userId: user.id, productId: p2.id, active: false },
    });
    await expect(
      prisma.trackedProduct.update({ where: { id: t2.id }, data: { active: true } }),
    ).rejects.toThrow(/PRODUCT_LIMIT_EXCEEDED/);
    await prisma.trackedProduct.update({ where: { id: t1.id }, data: { active: false } });
    await prisma.trackedProduct.update({ where: { id: t2.id }, data: { active: true } });
  });

  it("holds under concurrent inserts", async () => {
    const user = await makeUserRow(3);
    const products = await Promise.all(Array.from({ length: 8 }, () => makeProductRow()));
    const results = await Promise.allSettled(
      products.map((p) =>
        prisma.trackedProduct.create({ data: { userId: user.id, productId: p.id } }),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(await prisma.trackedProduct.count({ where: { userId: user.id, active: true } })).toBe(3);
  });
});
