import { cookies } from "next/headers";
import { rejectCrossSite } from "@/lib/csrf";
import { appUrl, callApi, SESSION_COOKIE } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Log in: exchange e-mail + password for an API session stored in an httpOnly cookie. */
export async function POST(request: Request) {
  const blocked = rejectCrossSite(request, appUrl());
  if (blocked) return blocked;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: { code: "VALIDATION_ERROR", message: "Ongeldige JSON" } },
      { status: 400 },
    );
  }
  const result = await callApi<{ token: string; expiresAt: string }>("/api/auth/login", {
    method: "POST",
    body,
    userAgent: request.headers.get("user-agent"),
  });
  if (result.status !== 200 || !result.body) {
    return Response.json(result.body ?? {}, {
      status: result.status === 200 ? 502 : result.status,
    });
  }
  (await cookies()).set(SESSION_COOKIE, result.body.token, {
    httpOnly: true,
    secure: appUrl().startsWith("https://"),
    sameSite: "strict",
    path: "/",
    expires: new Date(result.body.expiresAt),
  });
  return Response.json({ ok: true, expiresAt: result.body.expiresAt });
}

/** Log out: revoke the API session and remove the cookie. */
export async function DELETE(request: Request) {
  const blocked = rejectCrossSite(request, appUrl());
  if (blocked) return blocked;
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) await callApi("/api/auth/logout", { method: "POST", token });
  store.delete(SESSION_COOKIE);
  return new Response(null, { status: 204 });
}
