import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { createNotificationProcessor } from "./processor.js";

const process = createNotificationProcessor(pino({ level: "silent" }));

describe("notification processor (placeholder)", () => {
  it("accepts a valid job", async () => {
    const result = await process({
      id: "1",
      name: "notify",
      data: { outboxEventId: "8b0f5f0e-3c3a-4f7e-9d47-6a1f4d1f2c3b" },
    });
    expect(result.status).toBe("skipped");
  });

  it("rejects an invalid payload", async () => {
    await expect(process({ id: "2", name: "notify", data: {} })).rejects.toThrow();
  });
});
