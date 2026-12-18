import { cookies, headers as requestHeaders } from "next/headers";
import { clientIpFrom } from "./client-ip";
import { notFound, redirect } from "next/navigation";

/** httpOnly cookie holding the API session token (`pws_…`); never readable by scripts. */
export const SESSION_COOKIE = "pw_session";

export const appUrl = () => process.env.APP_URL ?? "http://localhost:3000";
const apiBase = () => process.env.API_INTERNAL_URL ?? "http://localhost:3001";

export async function sessionToken(): Promise<string | null> {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}

export interface ApiResult<T = unknown> {
  status: number;
  body: T | null;
}

/** The visitor's IP (set by Caddy), or null outside a request or without Caddy. */
async function currentClientIp(): Promise<string | null> {
  try {
    return clientIpFrom((await requestHeaders()).get("x-real-ip"));
  } catch {
    return null;
  }
}

/**
 * Server-side call to the internal API, authenticated with the session token. The visitor's
 * IP travels along as `X-Forwarded-For` (the API trusts it only from private networks).
 */
export async function callApi<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown; token?: string | null; userAgent?: string | null } = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = {};
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.userAgent) headers["user-agent"] = init.userAgent;
  const ip = await currentClientIp();
  if (ip) headers["x-forwarded-for"] = ip;
  try {
    const res = await fetch(new URL(path, apiBase()), {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as T) : null };
  } catch {
    return { status: 502, body: null };
  }
}

/**
 * Server components: GET from the API as the signed-in user. Redirects to the login page
 * without a (valid) session and shows the 404 page for unknown or foreign resources.
 */
export async function apiGet<T>(path: string, nextPath: string): Promise<T | null> {
  const token = await sessionToken();
  const login = `/login?next=${encodeURIComponent(nextPath)}`;
  if (!token) redirect(login);
  const result = await callApi<T>(path, { token });
  if (result.status === 401) redirect(login);
  if (result.status === 404 || result.status === 400) notFound();
  return result.status < 300 ? result.body : null;
}

export interface Me {
  id: string;
  email: string;
  name: string | null;
  role: "USER" | "ADMIN";
}
