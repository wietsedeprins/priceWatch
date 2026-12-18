import { cookies } from "next/headers";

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

/** Server-side call to the internal API, authenticated with the session token. */
export async function callApi<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown; token?: string | null; userAgent?: string | null } = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = {};
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.userAgent) headers["user-agent"] = init.userAgent;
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
