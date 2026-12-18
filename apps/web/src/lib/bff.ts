import { cookies } from "next/headers";
import { rejectCrossSite } from "./csrf";
import { appUrl, callApi, SESSION_COOKIE } from "./session";

const unauthorized = () =>
  Response.json({ error: { code: "UNAUTHORIZED", message: "Niet aangemeld" } }, { status: 401 });

/**
 * Forward a browser request to the internal API with the session token from the cookie
 * (backend-for-frontend: the API is never exposed publicly, the token never reaches JS).
 */
export async function forward(
  request: Request,
  apiPath: string,
  opts: { method?: string; withBody?: boolean } = {},
): Promise<Response> {
  const blocked = rejectCrossSite(request, appUrl());
  if (blocked) return blocked;
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return unauthorized();
  let body: unknown;
  if (opts.withBody) {
    try {
      body = await request.json();
    } catch {
      return Response.json(
        { error: { code: "VALIDATION_ERROR", message: "Ongeldige JSON" } },
        { status: 400 },
      );
    }
  }
  const result = await callApi(apiPath, {
    method: opts.method ?? request.method,
    token,
    userAgent: request.headers.get("user-agent"),
    ...(opts.withBody ? { body } : {}),
  });
  if (result.status === 204) return new Response(null, { status: 204 });
  return Response.json(result.body ?? {}, { status: result.status });
}
