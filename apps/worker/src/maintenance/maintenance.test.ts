import { pino } from "pino";
import { describe, expect, it, vi } from "vitest";
import { loadWorkerEnv, retentionPolicy } from "../env.js";
import { ensureMaintenanceSchedulers, MAINTENANCE_SCHEDULERS } from "../price-check/schedule.js";
import { createPriceCheckProcessor } from "../processor.js";

const logger = pino({ level: "silent" });
const BASE = {
  DATABASE_URL: "postgresql://u:p@localhost:5432/db",
  REDIS_URL: "redis://localhost:6379",
};

describe("maintenance jobs", () => {
  it("runs retention and outbox recovery through the processor", async () => {
    const retention = vi.fn(async () => ({ sessionsDays: 2 }));
    const reconcileOutbox = vi.fn(async () => ({ checked: 4, requeued: 1 }));
    const processor = createPriceCheckProcessor(logger, {
      runCheck: vi.fn(),
      enqueueDailyChecks: vi.fn(),
      syncSchedulers: vi.fn(),
      retention,
      reconcileOutbox,
    });
    expect(await processor({ id: "r1", name: "retention", data: {} })).toEqual({
      status: "retention",
      deleted: { sessionsDays: 2 },
    });
    expect(await processor({ id: "r2", name: "reconcile-outbox", data: {} })).toEqual({
      status: "reconciled",
      checked: 4,
      requeued: 1,
    });
  });

  it("creates only missing or changed maintenance schedulers", async () => {
    const existing = new Map<string, Record<string, unknown>>([
      ["sync-schedulers", { key: "sync-schedulers", every: "300000" }],
      ["retention", { key: "retention", pattern: "0 4 * * *", tz: "Europe/Brussels" }],
    ]);
    const queue = {
      getJobScheduler: vi.fn(async (id: string) => existing.get(id)),
      upsertJobScheduler: vi.fn(async () => ({}) as never),
    };
    const { created } = await ensureMaintenanceSchedulers(queue as never);
    // retention changed (03:30), reconcile-outbox missing; sync left alone.
    expect(created).toBe(2);
    const ids = queue.upsertJobScheduler.mock.calls.map((c) => (c as unknown[])[0]);
    expect(ids).toEqual(["retention", "reconcile-outbox"]);
    expect(MAINTENANCE_SCHEDULERS.find((s) => s.id === "retention")?.repeat).toEqual({
      pattern: "30 3 * * *",
      tz: "Europe/Brussels",
    });
  });
});

describe("retention configuration", () => {
  it("has safe defaults and keeps the price history", () => {
    const policy = retentionPolicy(loadWorkerEnv(BASE));
    expect(policy.priceObservationsDays).toBe(0);
    expect(policy.outboxDays).toBeLessThanOrEqual(policy.notificationLogsDays);
  });

  it("refuses an outbox retention that outlives the delivery logs or is too short", () => {
    expect(() =>
      loadWorkerEnv({
        ...BASE,
        RETENTION_OUTBOX_DAYS: "200",
        RETENTION_NOTIFICATION_LOGS_DAYS: "180",
      }),
    ).toThrow(/RETENTION_OUTBOX_DAYS/);
    expect(() => loadWorkerEnv({ ...BASE, RETENTION_OUTBOX_DAYS: "3" })).toThrow(
      /RETENTION_OUTBOX_DAYS/,
    );
  });
});
