import { forward } from "@/lib/bff";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return forward(request, "/api/notifications/test", { withBody: true });
}
