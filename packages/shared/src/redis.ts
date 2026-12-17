import { Redis } from "ioredis";

/**
 * Create an ioredis connection suitable for BullMQ
 * (maxRetriesPerRequest must be null for blocking worker connections).
 */
export function createRedisConnection(url: string): Redis {
  return new Redis(url, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: false,
  });
}

export async function checkRedis(redis: Pick<Redis, "ping">, timeoutMs = 2000): Promise<boolean> {
  try {
    const result = await withTimeout(redis.ping(), timeoutMs);
    return result === "PONG";
  } catch {
    return false;
  }
}

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
