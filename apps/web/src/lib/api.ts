export interface ApiHealth {
  status: "ok" | "degraded";
  checks: Record<string, "up" | "down">;
}

/** Server-side only: the API is not publicly reachable, the web container calls it internally. */
export async function getApiHealth(): Promise<ApiHealth | null> {
  const baseUrl = process.env.API_INTERNAL_URL ?? "http://localhost:3001";
  try {
    const res = await fetch(new URL("/api/health", baseUrl), {
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok && res.status !== 503) return null;
    return (await res.json()) as ApiHealth;
  } catch {
    return null;
  }
}
