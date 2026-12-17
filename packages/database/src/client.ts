import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

export interface CreatePrismaClientOptions {
  databaseUrl: string;
  /** Max pool connections per process. */
  poolMax?: number;
}

export function createPrismaClient(opts: CreatePrismaClientOptions): PrismaClient {
  const adapter = new PrismaPg({
    connectionString: opts.databaseUrl,
    max: opts.poolMax ?? 10,
    connectionTimeoutMillis: 5_000,
  });
  return new PrismaClient({ adapter });
}

/** Lightweight connectivity check used by health endpoints. */
export async function checkDatabase(prisma: Pick<PrismaClient, "$queryRaw">): Promise<boolean> {
  try {
    const rows = await prisma.$queryRaw<{ ok: number }[]>`SELECT 1 AS ok`;
    return rows[0]?.ok === 1;
  } catch {
    return false;
  }
}
