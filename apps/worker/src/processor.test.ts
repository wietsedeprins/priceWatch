import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { createPriceCheckProcessor } from "./processor.js";

const process = createPriceCheckProcessor(pino({ level: "silent" }));

describe("price check processor (placeholder)", () => {
  it("accepts a valid job", async () => {
    const result = await process({
      id: "1",
      name: "price-check",
      data: { trigger: "manual", requestedAt: new Date().toISOString() },
    });
    expect(result.status).toBe("skipped");
  });

  it("rejects an invalid payload", async () => {
    await expect(
      process({ id: "2", name: "price-check", data: { trigger: "x" } }),
    ).rejects.toThrow();
  });
});
