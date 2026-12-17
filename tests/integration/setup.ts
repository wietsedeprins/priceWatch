import path from "node:path";
import { fileURLToPath } from "node:url";

// Load the root .env (if present) so local runs pick up DATABASE_URL / REDIS_URL.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
try {
  process.loadEnvFile(path.join(root, ".env"));
} catch {
  // No .env (CI): variables come from the environment.
}

export const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://pricewatch:pricewatch_dev@localhost:5432/pricewatch";
export const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
