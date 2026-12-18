import { pino } from "pino";
import { describe, expect, it, vi } from "vitest";
import { loadWorkerEnv } from "./env.js";
import { createNotificationProcessor } from "./processor.js";

const ID = "8b0f5f0e-3c3a-4f7e-9d47-6a1f4d1f2c3b";
const summary = {
  status: "delivered" as const,
  targets: 1,
  sent: 1,
  alreadySent: 0,
  failedPermanently: 0,
  failedRetryable: 0,
  subscriptionsRemoved: 0,
};

describe("notification processor", () => {
  it("delivers the outbox event and knows the final attempt", async () => {
    const deliver = vi.fn(async () => summary);
    const process = createNotificationProcessor(pino({ level: "silent" }), { deliver });
    await process({
      id: "1",
      name: "alert.created",
      data: { outboxEventId: ID },
      attemptsMade: 0,
      opts: { attempts: 5 },
    });
    await process({
      id: "1",
      name: "alert.created",
      data: { outboxEventId: ID },
      attemptsMade: 4,
      opts: { attempts: 5 },
    });
    expect(deliver.mock.calls).toEqual([
      [ID, { finalAttempt: false }],
      [ID, { finalAttempt: true }],
    ]);
  });

  it("rejects an invalid payload without retrying", async () => {
    const process = createNotificationProcessor(pino({ level: "silent" }), {
      deliver: async () => summary,
    });
    await expect(process({ id: "2", name: "x", data: {} })).rejects.toMatchObject({
      name: "UnrecoverableError",
    });
  });
});

describe("notification worker env", () => {
  const base = {
    DATABASE_URL: "postgresql://u:p@localhost:5432/db",
    REDIS_URL: "redis://localhost:6379",
  };

  it("works without SMTP and push (both optional)", () => {
    const env = loadWorkerEnv(base);
    expect(env.SMTP_HOST).toBeUndefined();
    expect(env.VAPID_PRIVATE_KEY).toBeUndefined();
  });

  it("requires the VAPID keys together and refuses plaintext SMTP in production", () => {
    expect(() => loadWorkerEnv({ ...base, VAPID_PUBLIC_KEY: "B".repeat(87) })).toThrow(
      /VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT together/,
    );
    expect(() => loadWorkerEnv({ ...base, NODE_ENV: "production", SMTP_INSECURE: "true" })).toThrow(
      /Plaintext SMTP/,
    );
  });

  it("never echoes secret values in validation errors", () => {
    try {
      loadWorkerEnv({ ...base, VAPID_PRIVATE_KEY: "super-secret-but-invalid" });
      expect.unreachable();
    } catch (err) {
      expect(String(err)).not.toContain("super-secret-but-invalid");
    }
  });
});
