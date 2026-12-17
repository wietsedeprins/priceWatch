import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Load the root .env (if present) so local runs pick up DATABASE_URL / REDIS_URL.
try {
  process.loadEnvFile(path.join(ROOT, ".env"));
} catch {
  // No .env (CI): variables come from the environment.
}

const BASE_DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://pricewatch:pricewatch_dev@localhost:5432/pricewatch";

/** Integration tests never touch the development database: they use `<db>_test`. */
export function testDatabaseUrl(base = BASE_DATABASE_URL): string {
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/^\//, "")}_test`;
  return url.toString();
}

export const DATABASE_URL = testDatabaseUrl();
export const ADMIN_DATABASE_URL = BASE_DATABASE_URL;
export const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
