import { Prisma, type PrismaClient } from "@pricewatch/database";
import type { Logger } from "@pricewatch/shared";

/** Retention in days per data type; 0 = keep forever. */
export interface RetentionPolicy {
  /** Expired or revoked sessions. */
  sessionsDays: number;
  /** Revoked or expired API keys (the hash is useless afterwards; keeps the list short). */
  apiKeysDays: number;
  auditDays: number;
  /** Delivery logs in a final state (SENT/FAILED). */
  notificationLogsDays: number;
  /** Search runs with their search results (observations keep their prices). */
  searchRunsDays: number;
  /** Finished price checks (the check log). */
  priceChecksDays: number;
  /** Outbox events that were handed to the notifications queue. */
  outboxDays: number;
  /** Price history. Default 0: history drives charts and "lowest price" rules. */
  priceObservationsDays: number;
}

export const DEFAULT_RETENTION: RetentionPolicy = {
  sessionsDays: 30,
  apiKeysDays: 90,
  auditDays: 365,
  notificationLogsDays: 180,
  searchRunsDays: 90,
  priceChecksDays: 180,
  outboxDays: 30,
  priceObservationsDays: 0,
};

export type RetentionResult = Record<keyof RetentionPolicy, number>;

/** Rows per DELETE statement: keeps locks and WAL bursts short. */
const BATCH = 5_000;

/**
 * Delete old rows in batches. Each statement selects at most BATCH ids and deletes them,
 * so a large backlog never holds long locks; the loop stops when a batch comes back short.
 * Only data in a final state is removed (never running checks, pending deliveries,
 * unprocessed outbox events or active sessions).
 */
async function deleteInBatches(
  prisma: PrismaClient,
  table: string,
  where: Prisma.Sql,
): Promise<number> {
  let total = 0;
  for (;;) {
    const deleted = await prisma.$executeRaw`
      DELETE FROM ${Prisma.raw(`"${table}"`)} WHERE "id" IN (
        SELECT "id" FROM ${Prisma.raw(`"${table}"`)} WHERE ${where} LIMIT ${BATCH}
      )`;
    total += deleted;
    if (deleted < BATCH) return total;
  }
}

const cutoff = (now: Date, days: number) => new Date(now.getTime() - days * 24 * 3600_000);

export async function runRetention(
  prisma: PrismaClient,
  logger: Logger,
  policy: RetentionPolicy = DEFAULT_RETENTION,
  now = new Date(),
): Promise<RetentionResult> {
  const result: RetentionResult = {
    sessionsDays: 0,
    apiKeysDays: 0,
    auditDays: 0,
    notificationLogsDays: 0,
    searchRunsDays: 0,
    priceChecksDays: 0,
    outboxDays: 0,
    priceObservationsDays: 0,
  };
  const run = async (key: keyof RetentionPolicy, table: string, where: (c: Date) => Prisma.Sql) => {
    const days = policy[key];
    if (days > 0) result[key] = await deleteInBatches(prisma, table, where(cutoff(now, days)));
  };

  await run(
    "sessionsDays",
    "sessions",
    (c) => Prisma.sql`("expiresAt" < ${c} OR "revokedAt" < ${c})`,
  );
  await run(
    "apiKeysDays",
    "api_keys",
    (c) => Prisma.sql`("revokedAt" < ${c} OR ("expiresAt" IS NOT NULL AND "expiresAt" < ${c}))`,
  );
  await run("auditDays", "audit_logs", (c) => Prisma.sql`"createdAt" < ${c}`);
  await run(
    "notificationLogsDays",
    "notification_logs",
    (c) =>
      Prisma.sql`"createdAt" < ${c} AND "status" IN ('SENT'::"NotificationStatus", 'FAILED'::"NotificationStatus")`,
  );
  await run(
    "searchRunsDays",
    "search_runs",
    (c) => Prisma.sql`"createdAt" < ${c} AND "finishedAt" IS NOT NULL`,
  );
  await run(
    "priceChecksDays",
    "price_checks",
    (c) => Prisma.sql`"createdAt" < ${c} AND "finishedAt" IS NOT NULL`,
  );
  await run(
    "outboxDays",
    "outbox_events",
    (c) => Prisma.sql`"processedAt" IS NOT NULL AND "processedAt" < ${c}`,
  );
  await run("priceObservationsDays", "price_observations", (c) => Prisma.sql`"observedAt" < ${c}`);

  logger.info({ deleted: result, policy }, "Retention finished");
  return result;
}
