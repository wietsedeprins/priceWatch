import {
  generateApiKey,
  generateSessionToken,
  getDummyPasswordHash,
  hashPassword,
  verifyPassword,
  type Scope,
} from "@pricewatch/auth";
import type { PrismaClient, UserRole } from "@pricewatch/database";
import { ConflictError, NotFoundError } from "@pricewatch/shared";
import { writeAudit } from "../lib/audit.js";
import { iso } from "../lib/serialize.js";

export interface CreateUserInput {
  email: string;
  password: string;
  name?: string;
  role?: UserRole;
  /** Lower scrypt cost for tests only. */
  passwordHashParams?: { N?: number };
}

export async function createUser(prisma: PrismaClient, input: CreateUserInput) {
  const email = input.email.trim().toLowerCase();
  const passwordHash = await hashPassword(input.password, input.passwordHashParams);
  return prisma.$transaction(async (tx) => {
    if (await tx.user.findUnique({ where: { email }, select: { id: true } })) {
      throw new ConflictError("Er bestaat al een gebruiker met dit e-mailadres");
    }
    const user = await tx.user.create({
      data: {
        email,
        passwordHash,
        name: input.name ?? null,
        role: input.role ?? "USER",
        settings: { create: {} },
        // The account e-mail address is the default notification channel.
        notificationChannels: { create: { type: "EMAIL", destination: email } },
      },
    });
    await writeAudit(
      tx,
      { userId: user.id, actor: "system:cli" },
      { action: "user.create", entityType: "user", entityId: user.id },
    );
    return user;
  });
}

export async function setPassword(
  prisma: PrismaClient,
  email: string,
  password: string,
  params?: { N?: number },
) {
  const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
  if (!user) throw new NotFoundError("Gebruiker niet gevonden");
  const passwordHash = await hashPassword(password, params);
  await prisma.$transaction([
    prisma.user.update({ where: { id: user.id }, data: { passwordHash } }),
    // A password change invalidates all sessions.
    prisma.session.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
    prisma.auditLog.create({
      data: {
        userId: user.id,
        actor: "system:cli",
        action: "user.set_password",
        entityType: "user",
        entityId: user.id,
      },
    }),
  ]);
}

/** Returns a session token, or null when credentials are invalid (same timing either way). */
export async function login(
  prisma: PrismaClient,
  input: { email: string; password: string; userAgent?: string | undefined; ttlHours: number },
) {
  const user = await prisma.user.findUnique({ where: { email: input.email } });
  const hash = user?.passwordHash ?? (await getDummyPasswordHash());
  const valid = await verifyPassword(input.password, hash);

  if (!user || !user.passwordHash || !valid || !user.active) {
    if (user) {
      await prisma.auditLog.create({
        data: {
          userId: user.id,
          actor: "anonymous",
          action: "auth.login_failed",
          entityType: "user",
          entityId: user.id,
        },
      });
    }
    return null;
  }

  const { token, hash: tokenHash } = generateSessionToken();
  const expiresAt = new Date(Date.now() + input.ttlHours * 3600 * 1000);
  const session = await prisma.$transaction(async (tx) => {
    const s = await tx.session.create({
      data: {
        userId: user.id,
        tokenHash,
        expiresAt,
        userAgent: input.userAgent?.slice(0, 255) ?? null,
      },
    });
    await writeAudit(
      tx,
      { userId: user.id, actor: `session:${s.id}` },
      { action: "auth.login", entityType: "session", entityId: s.id },
    );
    return s;
  });
  return { token, expiresAt: expiresAt.toISOString(), sessionId: session.id, userId: user.id };
}

export async function logout(prisma: PrismaClient, userId: string, sessionId: string) {
  await prisma.$transaction(async (tx) => {
    await tx.session.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await writeAudit(
      tx,
      { userId, actor: `session:${sessionId}` },
      { action: "auth.logout", entityType: "session", entityId: sessionId },
    );
  });
}

export async function getMe(prisma: PrismaClient, userId: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    createdAt: iso(user.createdAt),
  };
}

// ---------------------------------------------------------------- API keys

export async function createApiKey(
  prisma: PrismaClient,
  actor: { userId: string; actor: string },
  input: { name: string; scopes: Scope[]; expiresInDays?: number | undefined },
) {
  const generated = generateApiKey();
  const expiresAt = input.expiresInDays
    ? new Date(Date.now() + input.expiresInDays * 86_400_000)
    : null;
  const key = await prisma.$transaction(async (tx) => {
    const k = await tx.apiKey.create({
      data: {
        userId: actor.userId,
        name: input.name,
        prefix: generated.displayPrefix,
        keyHash: generated.hash,
        scopes: [...new Set(input.scopes)],
        expiresAt,
      },
    });
    await writeAudit(tx, actor, {
      action: "api_key.create",
      entityType: "api_key",
      entityId: k.id,
      metadata: { name: k.name, scopes: k.scopes },
    });
    return k;
  });
  return { ...toApiKeyDto(key), key: generated.token };
}

export async function listApiKeys(prisma: PrismaClient, userId: string) {
  const keys = await prisma.apiKey.findMany({ where: { userId }, orderBy: { createdAt: "desc" } });
  return keys.map(toApiKeyDto);
}

export async function revokeApiKey(
  prisma: PrismaClient,
  actor: { userId: string; actor: string },
  id: string,
) {
  await prisma.$transaction(async (tx) => {
    const key = await tx.apiKey.findFirst({ where: { id, userId: actor.userId } });
    if (!key) throw new NotFoundError("API-sleutel niet gevonden");
    if (key.revokedAt) return;
    await tx.apiKey.update({ where: { id }, data: { revokedAt: new Date() } });
    await writeAudit(tx, actor, { action: "api_key.revoke", entityType: "api_key", entityId: id });
  });
}

function toApiKeyDto(k: {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
}) {
  return {
    id: k.id,
    name: k.name,
    prefix: k.prefix,
    scopes: k.scopes,
    expiresAt: iso(k.expiresAt),
    revokedAt: iso(k.revokedAt),
    lastUsedAt: iso(k.lastUsedAt),
    createdAt: iso(k.createdAt),
  };
}
