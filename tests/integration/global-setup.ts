import { execFileSync } from "node:child_process";
import path from "node:path";
import pg from "pg";
import { ADMIN_DATABASE_URL, DATABASE_URL, ROOT } from "./setup.js";

/**
 * Recreate the test database and apply all migrations with `prisma migrate deploy`
 * (exactly what production does). This doubles as the migration test.
 */
export default async function globalSetup(): Promise<void> {
  const dbName = new URL(DATABASE_URL).pathname.slice(1);
  if (!/^[a-z0-9_]+_test$/.test(dbName)) throw new Error(`Refusing to recreate database ${dbName}`);

  const admin = new pg.Client({ connectionString: ADMIN_DATABASE_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${dbName}"`);
  await admin.end();

  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    cwd: path.join(ROOT, "packages/database"),
    env: { ...process.env, DATABASE_URL },
    stdio: "pipe",
  });
}
