import { classifyToken, hashToken, hasScope, parseBearer, type Scope } from "@pricewatch/auth";
import type { PrismaClient } from "@pricewatch/database";
import { ForbiddenError, UnauthorizedError } from "@pricewatch/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { SESSION_SCOPES } from "@pricewatch/auth";
import type { AuthContext } from "./context.js";

const LAST_USED_UPDATE_INTERVAL_MS = 5 * 60 * 1000;

async function resolveCredential(prisma: PrismaClient, token: string): Promise<AuthContext | null> {
  const kind = classifyToken(token);
  if (!kind) return null;
  const tokenHash = hashToken(token);
  const now = new Date();

  if (kind === "session") {
    const session = await prisma.session.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        userId: true,
        expiresAt: true,
        revokedAt: true,
        lastUsedAt: true,
        user: { select: { active: true } },
      },
    });
    if (!session || session.revokedAt || session.expiresAt <= now || !session.user.active)
      return null;
    if (
      !session.lastUsedAt ||
      now.getTime() - session.lastUsedAt.getTime() > LAST_USED_UPDATE_INTERVAL_MS
    ) {
      void prisma.session
        .update({ where: { id: session.id }, data: { lastUsedAt: now } })
        .catch(() => {});
    }
    return {
      userId: session.userId,
      kind,
      credentialId: session.id,
      scopes: SESSION_SCOPES,
      actor: `session:${session.id}`,
    };
  }

  const key = await prisma.apiKey.findUnique({
    where: { keyHash: tokenHash },
    select: {
      id: true,
      userId: true,
      scopes: true,
      expiresAt: true,
      revokedAt: true,
      lastUsedAt: true,
      user: { select: { active: true } },
    },
  });
  if (!key || key.revokedAt || (key.expiresAt && key.expiresAt <= now) || !key.user.active)
    return null;
  if (!key.lastUsedAt || now.getTime() - key.lastUsedAt.getTime() > LAST_USED_UPDATE_INTERVAL_MS) {
    void prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: now } }).catch(() => {});
  }
  return {
    userId: key.userId,
    kind,
    credentialId: key.id,
    scopes: key.scopes,
    actor: `api_key:${key.id}`,
  };
}

function requiredScope(request: FastifyRequest): Scope {
  const configured = request.routeOptions.config.scope;
  if (configured) return configured;
  return request.method === "GET" || request.method === "HEAD" ? "read" : "write";
}

/**
 * Registers authentication + scope authorization for every route in this
 * (encapsulated) context, except routes marked `config: { public: true }`.
 */
export function registerAuthentication(app: FastifyInstance, prisma: PrismaClient): void {
  app.addHook("onRequest", async (request) => {
    if (request.routeOptions.config.public) return;
    const token = parseBearer(request.headers.authorization);
    if (!token) throw new UnauthorizedError();
    const auth = await resolveCredential(prisma, token);
    if (!auth) throw new UnauthorizedError("Ongeldige of verlopen sleutel");
    const scope = requiredScope(request);
    if (!hasScope(auth.scopes, scope)) throw new ForbiddenError(`Scope '${scope}' vereist`);
    request.auth = auth;
  });
}
