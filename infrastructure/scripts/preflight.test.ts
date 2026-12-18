import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "preflight.sh");
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const GOOD: Record<string, string> = {
  NODE_ENV: "production",
  LOG_PRETTY: "false",
  APP_URL: "https://prijzen.example.be",
  APP_DOMAIN: "prijzen.example.be",
  DB_PASSWORD: "a3f9c1d27b8e4f60a1b2c3d4e5f60718",
  REDIS_PASSWORD: "9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b",
  SEARCH_PROVIDER: "none",
  DISCOVERY_USER_AGENT: "PriceWatchBot/1.0 (+https://prijzen.example.be/bot)",
  SMTP_HOST: "smtp.example.be",
  SMTP_FROM: "PriceWatch <noreply@example.be>",
  VAPID_PUBLIC_KEY: "BPublic",
  VAPID_PRIVATE_KEY: "private",
  VAPID_SUBJECT: "mailto:admin@example.be",
};

function run(overrides: Record<string, string | undefined> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "preflight-"));
  dirs.push(dir);
  const env = { ...GOOD, ...overrides };
  const file = path.join(dir, ".env");
  writeFileSync(
    file,
    Object.entries(env)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}=${v}`)
      .join("\n") + "\n",
  );
  chmodSync(file, 0o600);
  const res = spawnSync("bash", [script, file], { encoding: "utf8" });
  return { code: res.status, out: res.stdout + res.stderr };
}

describe("production preflight", () => {
  it("accepts a complete production configuration", () => {
    const { code, out } = run();
    expect(out).toContain("0 fout(en)");
    expect(code).toBe(0);
  });

  it.each([
    [{ NODE_ENV: "development" }, "NODE_ENV"],
    [{ APP_URL: "http://prijzen.example.be" }, "APP_URL"],
    [{ DB_PASSWORD: "pricewatch_dev" }, "DB_PASSWORD"],
    [{ DB_PASSWORD: "short" }, "DB_PASSWORD"],
    [{ REDIS_PASSWORD: undefined }, "REDIS_PASSWORD"],
    [{ REDIS_PASSWORD: "p@ss/word:with#url-chars-1234567" }, "REDIS_PASSWORD"],
    [{ REDIS_PASSWORD: GOOD.DB_PASSWORD }, "verschillend"],
    [{ SEARCH_PROVIDER: "mock" }, "SEARCH_PROVIDER"],
    [{ SMTP_INSECURE: "true" }, "SMTP_INSECURE"],
    [{ VAPID_PRIVATE_KEY: undefined }, "VAPID"],
    [{ VAPID_PUBLIC_KEY: undefined, VAPID_PRIVATE_KEY: undefined }, "VAPID"],
    [{ MCP_REQUIRE_HTTPS: "false" }, "MCP_REQUIRE_HTTPS"],
  ])("refuses %o", (override, mention) => {
    const { code, out } = run(override);
    expect(code).toBe(1);
    expect(out).toMatch(new RegExp(`FOUT:.*${mention}`));
  });

  it("never prints secret values", () => {
    const { out } = run({ DB_PASSWORD: "short-secret-value" });
    expect(out).not.toContain("short-secret-value");
    expect(out).not.toContain(GOOD.REDIS_PASSWORD);
  });

  it("does not execute the file", () => {
    const { out } = run({ EVIL: "$(echo INJECTED >&2)" });
    expect(out).not.toContain("INJECTED");
  });
});
