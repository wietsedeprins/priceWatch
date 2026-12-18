#!/usr/bin/env node
/**
 * PriceWatch admin CLI (runs next to the API, talks to the database directly).
 *
 *   user:create   --email <e> [--name <n>] [--admin]     password from PRICEWATCH_PASSWORD or stdin
 *   user:password --email <e>                            password from PRICEWATCH_PASSWORD or stdin
 *   apikey:create --email <e> --name <n> [--scopes read,write] [--expires-days 90]
 *   apikey:list   --email <e>
 *   apikey:revoke --email <e> --id <uuid>
 *
 * Docker: docker compose run --rm api node dist/cli.js <command> ...
 */
import { isScope, type Scope } from "@pricewatch/auth";
import { createPrismaClient, type PrismaClient } from "@pricewatch/database";
import { databaseEnvSchema, isAppError, loadEnv } from "@pricewatch/shared";
import { parseArgs } from "node:util";
import {
  createApiKey,
  createUser,
  listApiKeys,
  revokeApiKey,
  setPassword,
} from "./services/users.js";

/* eslint-disable no-console -- CLI output is intended for the operator */

async function readPassword(): Promise<string> {
  const fromEnv = process.env.PRICEWATCH_PASSWORD;
  if (fromEnv) return fromEnv;
  if (process.stdin.isTTY) {
    throw new Error(
      "Geef het wachtwoord via PRICEWATCH_PASSWORD of via stdin (echo ... | pricewatch-cli ...)",
    );
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks)
    .toString("utf8")
    .replace(/\r?\n$/, "");
}

async function userIdByEmail(prisma: PrismaClient, email: string): Promise<string> {
  const user = await prisma.user.findUnique({
    where: { email: email.toLowerCase() },
    select: { id: true },
  });
  if (!user) throw new Error(`Gebruiker ${email} niet gevonden`);
  return user.id;
}

function required(value: string | undefined, name: string): string {
  if (!value) throw new Error(`--${name} is verplicht`);
  return value;
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    options: {
      email: { type: "string" },
      name: { type: "string" },
      admin: { type: "boolean", default: false },
      scopes: { type: "string", default: "read,write" },
      "expires-days": { type: "string" },
      id: { type: "string" },
    },
    strict: true,
  });

  const env = loadEnv(databaseEnvSchema);
  const prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL, poolMax: 2 });
  try {
    switch (command) {
      case "user:create": {
        const user = await createUser(prisma, {
          email: required(values.email, "email"),
          password: await readPassword(),
          ...(values.name ? { name: values.name } : {}),
          role: values.admin ? "ADMIN" : "USER",
        });
        console.log(JSON.stringify({ id: user.id, email: user.email, role: user.role }));
        break;
      }
      case "user:password": {
        await setPassword(prisma, required(values.email, "email"), await readPassword());
        console.log("Wachtwoord gewijzigd; bestaande sessies zijn ingetrokken.");
        break;
      }
      case "apikey:create": {
        const userId = await userIdByEmail(prisma, required(values.email, "email"));
        const scopes = values.scopes.split(",").map((s) => s.trim());
        const invalid = scopes.filter((s) => !isScope(s));
        if (invalid.length) throw new Error(`Onbekende scopes: ${invalid.join(", ")}`);
        const expires = values["expires-days"] ? Number(values["expires-days"]) : undefined;
        if (expires !== undefined && (!Number.isInteger(expires) || expires < 1))
          throw new Error("--expires-days moet een positief geheel getal zijn");
        const key = await createApiKey(
          prisma,
          { userId, actor: "system:cli" },
          {
            name: required(values.name, "name"),
            scopes: scopes as Scope[],
            expiresInDays: expires,
          },
        );
        console.log(JSON.stringify(key, null, 2));
        console.error("Bewaar deze sleutel veilig: hij wordt niet opnieuw getoond.");
        break;
      }
      case "apikey:list": {
        const userId = await userIdByEmail(prisma, required(values.email, "email"));
        console.log(JSON.stringify(await listApiKeys(prisma, userId), null, 2));
        break;
      }
      case "apikey:revoke": {
        const userId = await userIdByEmail(prisma, required(values.email, "email"));
        await revokeApiKey(prisma, { userId, actor: "system:cli" }, required(values.id, "id"));
        console.log("Sleutel ingetrokken.");
        break;
      }
      default:
        console.error(
          "Gebruik: user:create | user:password | apikey:create | apikey:list | apikey:revoke",
        );
        process.exitCode = 2;
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(isAppError(err) || err instanceof Error ? `Fout: ${err.message}` : err);
  process.exit(1);
});
