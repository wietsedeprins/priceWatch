/**
 * CSRF protection for the web app's own API routes (cookie session):
 * - the session cookie is SameSite=Strict and httpOnly;
 * - state-changing requests must carry an Origin header equal to the app's origin;
 * - they must send JSON (a cross-site HTML form cannot set that content type).
 * Returns an error response, or null when the request may proceed.
 */
export function rejectCrossSite(request: Request, appUrl: string): Response | null {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return null;
  const allowed = new Set([new URL(appUrl).origin, new URL(request.url).origin]);
  const origin = request.headers.get("origin");
  if (!origin || !allowed.has(origin)) {
    return Response.json(
      { error: { code: "FORBIDDEN", message: "Ongeldige oorsprong" } },
      { status: 403 },
    );
  }
  const type = request.headers.get("content-type") ?? "";
  const hasBody = request.headers.get("content-length") !== "0" && request.method !== "DELETE";
  if (hasBody && !type.toLowerCase().startsWith("application/json")) {
    return Response.json(
      { error: { code: "UNSUPPORTED_MEDIA_TYPE", message: "Verwacht JSON" } },
      { status: 415 },
    );
  }
  return null;
}
