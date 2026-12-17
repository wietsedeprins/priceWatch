import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  baseEnvSchema,
  databaseEnvSchema,
  defaultsEnvSchema,
  EnvValidationError,
  loadEnv,
  redisEnvSchema,
} from "./env.js";

const schema = baseEnvSchema.extend(databaseEnvSchema.shape).extend(redisEnvSchema.shape);

describe("loadEnv", () => {
  it("parses valid configuration and applies defaults", () => {
    const env = loadEnv(schema, {
      DATABASE_URL: "postgresql://u:p@localhost:5432/db",
      REDIS_URL: "redis://localhost:6379",
    });
    expect(env.NODE_ENV).toBe("development");
    expect(env.LOG_LEVEL).toBe("info");
    expect(env.LOG_PRETTY).toBe(false);
  });

  it("treats empty strings as unset", () => {
    const env = loadEnv(baseEnvSchema, { LOG_LEVEL: "" });
    expect(env.LOG_LEVEL).toBe("info");
  });

  it("rejects invalid URLs without leaking values", () => {
    try {
      loadEnv(schema, { DATABASE_URL: "mysql://secret@host/db", REDIS_URL: "redis://x:6379" });
      expect.fail("should throw");
    } catch (err) {
      expect(err).toBeInstanceOf(EnvValidationError);
      expect((err as Error).message).toContain("DATABASE_URL");
      expect((err as Error).message).not.toContain("secret");
    }
  });

  it("parses default countries and rejects unsupported ones", () => {
    expect(loadEnv(defaultsEnvSchema, {}).DEFAULT_COUNTRIES).toEqual(["BE", "NL", "DE", "FR"]);
    expect(loadEnv(defaultsEnvSchema, { DEFAULT_COUNTRIES: "be, nl" }).DEFAULT_COUNTRIES).toEqual([
      "BE",
      "NL",
    ]);
    expect(() => loadEnv(defaultsEnvSchema, { DEFAULT_COUNTRIES: "BE,US" })).toThrow(
      EnvValidationError,
    );
  });

  it("coerces numeric values", () => {
    expect(loadEnv(defaultsEnvSchema, { DEFAULT_PRODUCT_LIMIT: "25" }).DEFAULT_PRODUCT_LIMIT).toBe(
      25,
    );
    expect(() => loadEnv(defaultsEnvSchema, { DEFAULT_PRODUCT_LIMIT: "-1" })).toThrow();
  });

  it("works with arbitrary schemas", () => {
    expect(loadEnv(z.object({ A: z.string() }), { A: "x" })).toEqual({ A: "x" });
  });
});
