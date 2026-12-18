import type { Redis } from "ioredis";

/** Minimal Redis surface for the check lock (a BullMQ ioredis connection fits). */
export type LockRedis = Pick<Redis, "set" | "get" | "eval">;

const RELEASE = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

export const checkLockKey = (trackedProductId: string) =>
  `pricewatch:lock:price-check:${trackedProductId}`;

/**
 * Per-product lock so two jobs never check the same product at the same time (for
 * example a manual check while the daily check runs). The owner token is the job id:
 * a retry of the same job (after a crash or a stalled worker) takes the lock over
 * instead of waiting for it to expire.
 */
export async function acquireCheckLock(
  redis: LockRedis,
  trackedProductId: string,
  owner: string,
  ttlMs: number,
): Promise<boolean> {
  const key = checkLockKey(trackedProductId);
  if ((await redis.set(key, owner, "PX", ttlMs, "NX")) === "OK") return true;
  if ((await redis.get(key)) === owner) {
    await redis.set(key, owner, "PX", ttlMs, "XX");
    return true;
  }
  return false;
}

export async function releaseCheckLock(
  redis: LockRedis,
  trackedProductId: string,
  owner: string,
): Promise<void> {
  await redis.eval(RELEASE, 1, checkLockKey(trackedProductId), owner);
}
