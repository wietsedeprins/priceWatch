import { describe, expect, it } from "vitest";
import {
  classifyToken,
  generateApiKey,
  generateSessionToken,
  hashPassword,
  hashToken,
  hasScope,
  isScope,
  parseBearer,
  verifyPassword,
} from "./index.js";

// Low cost factor keeps unit tests fast; production uses the default (2^17).
const FAST = { N: 2 ** 10 };

describe("passwords", () => {
  it("hashes and verifies", async () => {
    const hash = await hashPassword("correct horse battery", FAST);
    expect(hash).toMatch(/^scrypt\$1024\$8\$1\$/);
    expect(await verifyPassword("correct horse battery", hash)).toBe(true);
    expect(await verifyPassword("wrong horse battery!", hash)).toBe(false);
  });

  it("uses a random salt", async () => {
    const a = await hashPassword("same password 123", FAST);
    const b = await hashPassword("same password 123", FAST);
    expect(a).not.toBe(b);
  });

  it("rejects too short passwords and malformed hashes", async () => {
    await expect(hashPassword("short", FAST)).rejects.toThrow();
    expect(await verifyPassword("whatever", "not-a-hash")).toBe(false);
    expect(await verifyPassword("whatever", "scrypt$x$y$z$a$b")).toBe(false);
  });
});

describe("tokens", () => {
  it("generates distinct, classifiable tokens", () => {
    const key = generateApiKey();
    const session = generateSessionToken();
    expect(classifyToken(key.token)).toBe("api_key");
    expect(classifyToken(session.token)).toBe("session");
    expect(key.token).not.toBe(generateApiKey().token);
    expect(key.hash).toBe(hashToken(key.token));
    expect(key.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(key.displayPrefix).toBe(key.token.slice(0, 12));
  });

  it("rejects malformed tokens", () => {
    expect(classifyToken("pwk_short")).toBeNull();
    expect(classifyToken("Bearer x")).toBeNull();
    expect(classifyToken(`xyz_${"a".repeat(43)}`)).toBeNull();
  });

  it("parses bearer headers", () => {
    expect(parseBearer("Bearer abc")).toBe("abc");
    expect(parseBearer("bearer   abc ")).toBe("abc");
    expect(parseBearer("Basic abc")).toBeNull();
    expect(parseBearer(undefined)).toBeNull();
  });
});

describe("scopes", () => {
  it("checks scopes", () => {
    expect(isScope("read")).toBe(true);
    expect(isScope("root")).toBe(false);
    expect(hasScope(["read"], "write")).toBe(false);
    expect(hasScope(["read", "write"], "write")).toBe(true);
  });
});
