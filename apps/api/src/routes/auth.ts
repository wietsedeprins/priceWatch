import type { PrismaClient } from "@pricewatch/database";
import { UnauthorizedError } from "@pricewatch/shared";
import type { FastifyInstance } from "fastify";
import { requireAuth } from "../auth/context.js";
import { createApiKeyBody, loginBody, uuidParam } from "../schemas/index.js";
import {
  createApiKey,
  getMe,
  listApiKeys,
  login,
  logout,
  revokeApiKey,
} from "../services/users.js";

export interface AuthRouteOptions {
  prisma: PrismaClient;
  sessionTtlHours: number;
  loginRateLimitMax: number;
}

export async function authRoutes(app: FastifyInstance, opts: AuthRouteOptions): Promise<void> {
  const { prisma } = opts;

  app.post(
    "/api/auth/login",
    {
      config: { public: true, rateLimit: { max: opts.loginRateLimitMax, timeWindow: "1 minute" } },
    },
    async (request) => {
      const body = loginBody.parse(request.body);
      const result = await login(prisma, {
        ...body,
        userAgent: request.headers["user-agent"],
        ttlHours: opts.sessionTtlHours,
      });
      if (!result) throw new UnauthorizedError("Ongeldige inloggegevens");
      return { token: result.token, expiresAt: result.expiresAt };
    },
  );

  app.post("/api/auth/logout", { config: { scope: "read" } }, async (request, reply) => {
    const auth = requireAuth(request);
    if (auth.kind !== "session") throw new UnauthorizedError("Alleen sessies kunnen uitloggen");
    await logout(prisma, auth.userId, auth.credentialId);
    return reply.status(204).send();
  });

  app.get("/api/auth/me", async (request) => {
    const auth = requireAuth(request);
    return {
      ...(await getMe(prisma, auth.userId)),
      auth: { kind: auth.kind, scopes: auth.scopes },
    };
  });

  app.get("/api/api-keys", { config: { scope: "admin" } }, async (request) => {
    return { data: await listApiKeys(prisma, requireAuth(request).userId) };
  });

  app.post("/api/api-keys", { config: { scope: "admin" } }, async (request, reply) => {
    const body = createApiKeyBody.parse(request.body);
    const created = await createApiKey(prisma, requireAuth(request), body);
    return reply.status(201).send(created);
  });

  app.delete("/api/api-keys/:id", { config: { scope: "admin" } }, async (request, reply) => {
    const { id } = uuidParam.parse(request.params);
    await revokeApiKey(prisma, requireAuth(request), id);
    return reply.status(204).send();
  });
}
