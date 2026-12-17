import type { Prisma } from "@pricewatch/database";
import type { AuthContext } from "../auth/context.js";

export interface AuditEntry {
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Prisma.InputJsonValue;
}

type AuditClient = Pick<Prisma.TransactionClient, "auditLog">;

/** Write an audit log row. Call inside the same transaction as the mutation. */
export async function writeAudit(
  db: AuditClient,
  actor: Pick<AuthContext, "userId" | "actor"> | { userId: string | null; actor: string },
  entry: AuditEntry,
): Promise<void> {
  await db.auditLog.create({
    data: {
      userId: actor.userId,
      actor: actor.actor,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      ...(entry.metadata !== undefined ? { metadata: entry.metadata } : {}),
    },
  });
}
