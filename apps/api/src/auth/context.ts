import type { Scope } from "@pricewatch/auth";
import { UnauthorizedError } from "@pricewatch/shared";
import type { FastifyRequest } from "fastify";

export interface AuthContext {
  userId: string;
  kind: "session" | "api_key";
  credentialId: string;
  scopes: readonly string[];
  /** Audit actor string, e.g. "session:<id>" or "api_key:<id>". */
  actor: string;
}

declare module "fastify" {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
  interface FastifyContextConfig {
    /** Required scope; defaults to "read" for GET/HEAD and "write" otherwise. */
    scope?: Scope;
    /** Route is reachable without authentication. */
    public?: boolean;
  }
}

/** Returns the authenticated context or throws 401 (use in protected handlers). */
export function requireAuth(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new UnauthorizedError();
  return request.auth;
}
