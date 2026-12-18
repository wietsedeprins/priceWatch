import { forward } from "@/lib/bff";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return forward(request, "/api/push/vapid-public-key");
}
