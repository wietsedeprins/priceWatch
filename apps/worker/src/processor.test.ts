import { pino } from "pino";
import { describe, expect, it, vi } from "vitest";
import { createPriceCheckProcessor } from "./processor.js";

const logger = pino({ level: "silent" });
const ID = "6f1c1e9e-8a40-4c43-9a59-6a8d1f1c2b3a";

describe("price check processor", () => {
  it("skips jobs without a tracked product (daily fan-out is Sprint 3)", async () => {
    const result = await createPriceCheckProcessor(logger)({
      id: "1",
      name: "price-check",
      data: { trigger: "manual", requestedAt: new Date().toISOString() },
    });
    expect(result.status).toBe("skipped");
  });

  it("rejects an invalid payload", async () => {
    await expect(
      createPriceCheckProcessor(logger)({ id: "2", name: "price-check", data: { trigger: "x" } }),
    ).rejects.toThrow();
  });

  it("runs discovery with the job id as idempotency key", async () => {
    const discover = vi.fn(async () => ({
      trackedProductId: ID,
      status: "COMPLETED" as const,
      offersAccepted: 2,
      offersVerified: 1,
      persisted: { runsCreated: 1, runsSkipped: 0, offersUpserted: 2, observationsCreated: 2 },
    }));
    const process = createPriceCheckProcessor(logger, { discover });
    const job = {
      id: "42",
      name: "price-check",
      data: { trigger: "manual", trackedProductId: ID, requestedAt: new Date().toISOString() },
    };
    const result = await process(job);
    expect(result.status).toBe("completed");
    expect(discover).toHaveBeenCalledWith(ID, "job:42");
  });

  it("reports missing or inactive products as skipped", async () => {
    const process = createPriceCheckProcessor(logger, { discover: async () => null });
    const result = await process({
      id: "3",
      name: "price-check",
      data: { trigger: "daily", trackedProductId: ID, requestedAt: new Date().toISOString() },
    });
    expect(result).toEqual({ status: "skipped", reason: "Tracked product missing or inactive" });
  });
});
