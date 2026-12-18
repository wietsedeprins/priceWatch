import { dailyCheckJobId, localDate, manualCheckJobId } from "@pricewatch/shared";
import { getNextMillis } from "bullmq";
import { pino } from "pino";
import { describe, expect, it, vi } from "vitest";
import { acquireCheckLock, releaseCheckLock, type LockRedis } from "./price-check/lock.js";
import { dailyScheduleFor } from "./price-check/schedule.js";
import { createPriceCheckProcessor, scheduledAt, type PriceCheckDeps } from "./processor.js";

const logger = pino({ level: "silent" });
const TP = "6f1c1e9e-8a40-4c43-9a59-6a8d1f1c2b3a";
const USER = "0b7c4c1e-1d2f-4a5b-8c9d-0e1f2a3b4c5d";

/** In-memory stand-in for the three Redis commands the lock uses. */
function fakeRedis(): LockRedis & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    set: (async (key: string, value: string, _px: string, _ttl: number, mode: string) => {
      if (mode === "NX" && store.has(key)) return null;
      if (mode === "XX" && !store.has(key)) return null;
      store.set(key, value);
      return "OK";
    }) as unknown as LockRedis["set"],
    get: (async (key: string) => store.get(key) ?? null) as unknown as LockRedis["get"],
    eval: (async (_script: string, _n: number, key: string, owner: string) => {
      if (store.get(key) === owner) {
        store.delete(key);
        return 1;
      }
      return 0;
    }) as unknown as LockRedis["eval"],
  };
}

function deps(overrides: Partial<PriceCheckDeps> = {}): PriceCheckDeps {
  return {
    runCheck: vi.fn(async () => ({ status: "skipped" as const, reason: "test" })),
    enqueueDailyChecks: vi.fn(async () => ({ checkDate: "2027-03-28", enqueued: 3 })),
    syncSchedulers: vi.fn(async () => ({ upserted: 1, unchanged: 0, removed: 0 })),
    ...overrides,
  };
}

describe("price check processor", () => {
  it("runs a product check with the job id as check key", async () => {
    const d = deps();
    const result = await createPriceCheckProcessor(
      logger,
      d,
    )({
      id: "manual_x_1",
      name: "check-product",
      data: { trigger: "manual", trackedProductId: TP },
    });
    expect(result).toEqual({ status: "skipped", reason: "test" });
    expect(d.runCheck).toHaveBeenCalledWith({
      trackedProductId: TP,
      checkKey: "manual_x_1",
      trigger: "manual",
    });
  });

  it("fans out a daily run for the scheduled moment, not the processing moment", async () => {
    const d = deps();
    const planned = Date.UTC(2027, 2, 28, 5, 0); // 07:00 CEST
    const result = await createPriceCheckProcessor(
      logger,
      d,
    )({
      id: `repeat:daily-check_${USER}:${planned}`,
      name: "daily-run",
      data: { trigger: "daily", userId: USER },
      opts: { prevMillis: planned },
      timestamp: planned - 86_400_000,
    });
    expect(result).toEqual({ status: "fanned-out", checkDate: "2027-03-28", enqueued: 3 });
    expect(d.enqueueDailyChecks).toHaveBeenCalledWith(USER, new Date(planned));
  });

  it("syncs schedulers", async () => {
    const d = deps();
    const result = await createPriceCheckProcessor(
      logger,
      d,
    )({
      id: "s",
      name: "sync-schedulers",
      data: {},
    });
    expect(result).toMatchObject({ status: "synced", upserted: 1 });
  });

  it("rejects invalid payloads and unknown jobs without retrying", async () => {
    const process = createPriceCheckProcessor(logger, deps());
    const bad = process({ id: "1", name: "check-product", data: { trigger: "x" } });
    await expect(bad).rejects.toThrow("Invalid check-product payload");
    await expect(bad).rejects.toMatchObject({ name: "UnrecoverableError" });
    await expect(process({ id: "2", name: "price-check", data: {} })).rejects.toMatchObject({
      name: "UnrecoverableError",
    });
  });

  it("skips a check while another job holds the product lock, and releases its own", async () => {
    const redis = fakeRedis();
    let release!: () => void;
    const blocker = new Promise<void>((r) => (release = r));
    const runCheck = vi.fn(async () => {
      await blocker;
      return { status: "skipped" as const, reason: "done" };
    });
    const process = createPriceCheckProcessor(
      logger,
      deps({ runCheck, lock: { redis, ttlMs: 60_000 } }),
    );
    const data = { trigger: "daily", trackedProductId: TP };
    const first = process({ id: "check_a", name: "check-product", data });
    await vi.waitFor(() => expect(runCheck).toHaveBeenCalledTimes(1));
    const second = await process({ id: "manual_b", name: "check-product", data });
    expect(second).toEqual({
      status: "skipped",
      reason: "Another check of this product is running",
    });
    release();
    await first;
    expect(redis.store.size).toBe(0);
    expect(runCheck).toHaveBeenCalledTimes(1);
  });
});

describe("check lock (worker restart)", () => {
  it("lets a retry of the same job take over its lock after a crash", async () => {
    const redis = fakeRedis();
    expect(await acquireCheckLock(redis, TP, "job-1", 60_000)).toBe(true);
    // The worker died without releasing: the retried job has the same id.
    expect(await acquireCheckLock(redis, TP, "job-1", 60_000)).toBe(true);
    expect(await acquireCheckLock(redis, TP, "job-2", 60_000)).toBe(false);
    await releaseCheckLock(redis, TP, "job-2"); // not the owner: no effect
    expect(redis.store.size).toBe(1);
    await releaseCheckLock(redis, TP, "job-1");
    expect(await acquireCheckLock(redis, TP, "job-2", 60_000)).toBe(true);
  });
});

describe("daily schedule (DST-safe)", () => {
  const brussels = { timezone: "Europe/Brussels", dailyCheckTime: "07:00" };

  it("maps user settings to a cron pattern in the user's time zone", () => {
    expect(dailyScheduleFor(brussels)).toEqual({ pattern: "0 7 * * *", tz: "Europe/Brussels" });
    expect(dailyScheduleFor(null)).toEqual({ pattern: "0 7 * * *", tz: "Europe/Brussels" });
    expect(dailyScheduleFor({ timezone: "Mars/Olympus", dailyCheckTime: "25:00" })).toEqual({
      pattern: "0 7 * * *",
      tz: "Europe/Brussels",
    });
    expect(dailyScheduleFor({ timezone: "Europe/Paris", dailyCheckTime: "06:30" })).toEqual({
      pattern: "30 6 * * *",
      tz: "Europe/Paris",
    });
  });

  const next = (fromIso: string) => {
    const { pattern, tz } = dailyScheduleFor(brussels);
    return new Date(getNextMillis(Date.parse(fromIso), { pattern, tz })!).toISOString();
  };

  it("runs at 07:00 local time in winter (CET, UTC+1)", () => {
    expect(next("2027-01-15T12:00:00Z")).toBe("2027-01-16T06:00:00.000Z");
  });

  it("runs at 07:00 local time on the spring-forward day and after it (CEST, UTC+2)", () => {
    // 28 March 2027: clocks go from 02:00 to 03:00.
    expect(next("2027-03-27T12:00:00Z")).toBe("2027-03-28T05:00:00.000Z");
    expect(next("2027-03-28T05:30:00Z")).toBe("2027-03-29T05:00:00.000Z");
  });

  it("runs at 07:00 local time on the fall-back day (back to CET)", () => {
    // 31 October 2027: clocks go from 03:00 back to 02:00.
    expect(next("2027-10-30T12:00:00Z")).toBe("2027-10-31T06:00:00.000Z");
  });

  it("assigns daily checks to the local calendar day", () => {
    // 23:30 UTC on 30 June is already 1 July in Brussels.
    expect(localDate(new Date("2027-06-30T23:30:00Z"), "Europe/Brussels")).toBe("2027-07-01");
    expect(dailyCheckJobId(TP, "2027-07-01")).toBe(`check_${TP}_20270701`);
  });

  it("uses job ids BullMQ accepts (no ':' and not an integer)", () => {
    const ids = [
      dailyCheckJobId(TP, "2027-07-01"),
      manualCheckJobId(TP, new Date("2027-07-01T10:00:30Z")),
    ];
    for (const id of ids) {
      expect(id).not.toContain(":");
      expect(Number.isInteger(Number(id))).toBe(false);
    }
    // Same minute -> same id (double click), next minute -> new id.
    expect(manualCheckJobId(TP, new Date("2027-07-01T10:00:59Z"))).toBe(ids[1]);
    expect(manualCheckJobId(TP, new Date("2027-07-01T10:01:00Z"))).not.toBe(ids[1]);
  });

  it("falls back to the job timestamp when no scheduler time is known", () => {
    expect(scheduledAt({ id: "1", name: "daily-run", data: {}, timestamp: 1000 })).toEqual(
      new Date(1000),
    );
  });
});
