import { describe, expect, it } from "vitest";
import {
  checkProductJobSchema,
  dailyCronPattern,
  dailySchedulerId,
  isValidTimeZone,
  localDate,
} from "./jobs.js";

describe("price-check job contract", () => {
  it("converts HH:MM to a cron pattern and rejects invalid times", () => {
    expect(dailyCronPattern("07:00")).toBe("0 7 * * *");
    expect(dailyCronPattern("23:59")).toBe("59 23 * * *");
    expect(() => dailyCronPattern("24:00")).toThrow(RangeError);
    expect(() => dailyCronPattern("7:00")).toThrow(RangeError);
  });

  it("validates time zones and computes local calendar days", () => {
    expect(isValidTimeZone("Europe/Brussels")).toBe(true);
    expect(isValidTimeZone("Nowhere/Land")).toBe(false);
    expect(localDate(new Date("2027-10-30T22:30:00Z"), "Europe/Brussels")).toBe("2027-10-31");
    expect(localDate(new Date("2027-10-30T22:30:00Z"), "UTC")).toBe("2027-10-30");
  });

  it("builds scheduler ids without ':' and validates payloads", () => {
    expect(dailySchedulerId("u1")).toBe("daily-check_u1");
    expect(
      checkProductJobSchema.safeParse({
        trigger: "daily",
        trackedProductId: "6f1c1e9e-8a40-4c43-9a59-6a8d1f1c2b3a",
        checkDate: "2027-03-28",
      }).success,
    ).toBe(true);
    expect(
      checkProductJobSchema.safeParse({ trigger: "daily", trackedProductId: "x" }).success,
    ).toBe(false);
  });
});
