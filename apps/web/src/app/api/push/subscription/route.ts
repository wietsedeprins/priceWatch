import { forward } from "@/lib/bff";

export const dynamic = "force-dynamic";

/** Register this browser's push subscription (JSON from PushSubscription.toJSON()). */
export function POST(request: Request) {
  return forward(request, "/api/push/subscriptions", { withBody: true });
}

/** Remove this browser's subscription: body { endpoint }. */
export function DELETE(request: Request) {
  return forward(request, "/api/push/subscriptions", { withBody: true });
}
