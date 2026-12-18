"use client";

export interface MutationResult<T = unknown> {
  ok: boolean;
  status: number;
  data: T | null;
  error: string | null;
}

/** Browser -> BFF proxy (same origin; the session cookie is httpOnly and SameSite=Strict). */
export async function apiCall<T = unknown>(
  path: string,
  method: "GET" | "POST" | "PATCH" | "DELETE" = "GET",
  body?: unknown,
): Promise<MutationResult<T>> {
  try {
    const res = await fetch(`/api/pw/${path.replace(/^\//, "")}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    const data = text ? (JSON.parse(text) as unknown) : null;
    const error = res.ok
      ? null
      : ((data as { error?: { message?: string } } | null)?.error?.message ?? `Fout ${res.status}`);
    if (res.status === 401)
      window.location.assign(`/login?next=${encodeURIComponent(location.pathname)}`);
    return { ok: res.ok, status: res.status, data: (res.ok ? data : null) as T | null, error };
  } catch {
    return { ok: false, status: 0, data: null, error: "Geen verbinding met de server" };
  }
}
