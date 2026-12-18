import { EnvValidationError } from "@pricewatch/shared";
import { describe, expect, it } from "vitest";
import { loadApiEnv } from "./env.js";

const BASE = {
  DATABASE_URL: "postgresql://u:p@localhost:5432/db",
  REDIS_URL: "redis://localhost:6379",
};

describe("API environment", () => {
  it("trusts only private networks for X-Forwarded-For by default", () => {
    expect(loadApiEnv(BASE).API_TRUST_PROXY).toBe("loopback,linklocal,uniquelocal");
  });

  it("requires an https APP_URL in production", () => {
    expect(() =>
      loadApiEnv({ ...BASE, NODE_ENV: "production", APP_URL: "http://example.be" }),
    ).toThrow(EnvValidationError);
    expect(
      loadApiEnv({ ...BASE, NODE_ENV: "production", APP_URL: "https://example.be" }).APP_URL,
    ).toBe("https://example.be");
    expect(loadApiEnv({ ...BASE, APP_URL: "http://localhost:3000" }).NODE_ENV).toBe("development");
  });

  it("rejects odd trust-proxy values", () => {
    expect(() => loadApiEnv({ ...BASE, API_TRUST_PROXY: "$(rm -rf)" })).toThrow(EnvValidationError);
  });
});
