import { createHash, randomBytes } from "node:crypto";

export const API_KEY_PREFIX = "pwk_";
export const SESSION_TOKEN_PREFIX = "pws_";

export type TokenKind = "api_key" | "session";

export interface GeneratedToken {
  /** Full secret: shown to the user exactly once, never stored. */
  token: string;
  /** SHA-256 hex digest: the only thing stored in the database. */
  hash: string;
  /** Non-secret identifying prefix (for listing keys), e.g. "pwk_AbC123de". */
  displayPrefix: string;
}

function generate(prefix: string): GeneratedToken {
  const secret = randomBytes(32).toString("base64url");
  const token = `${prefix}${secret}`;
  return { token, hash: hashToken(token), displayPrefix: token.slice(0, prefix.length + 8) };
}

export const generateApiKey = (): GeneratedToken => generate(API_KEY_PREFIX);
export const generateSessionToken = (): GeneratedToken => generate(SESSION_TOKEN_PREFIX);

/** Tokens carry 256 bits of entropy, so a fast unsalted hash is appropriate. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

const TOKEN_PATTERN = /^(pwk_|pws_)[A-Za-z0-9_-]{43}$/;

export function classifyToken(token: string): TokenKind | null {
  if (!TOKEN_PATTERN.test(token)) return null;
  return token.startsWith(API_KEY_PREFIX) ? "api_key" : "session";
}

/** Extract a bearer token from an Authorization header value. */
export function parseBearer(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}
