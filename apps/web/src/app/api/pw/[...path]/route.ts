import { forward } from "@/lib/bff";
import { isAllowedProxyCall, PROXY_QUERY_PARAMS } from "@/lib/proxy-routes";

type Context = { params: Promise<{ path: string[] }> };

async function handle(request: Request, { params }: Context): Promise<Response> {
  const { path } = await params;
  const joined = path.join("/");
  if (!isAllowedProxyCall(request.method, joined)) {
    return Response.json(
      { error: { code: "NOT_FOUND", message: "Niet gevonden" } },
      { status: 404 },
    );
  }
  const incoming = new URL(request.url).searchParams;
  const query = new URLSearchParams();
  for (const key of PROXY_QUERY_PARAMS) {
    const value = incoming.get(key);
    if (value !== null) query.set(key, value);
  }
  const qs = query.size ? `?${query}` : "";
  const hasBody = request.method === "POST" || request.method === "PATCH";
  const withBody =
    hasBody && request.headers.get("content-length") !== "0" && request.body !== null;
  return forward(request, `/api/${joined}${qs}`, { withBody });
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;
