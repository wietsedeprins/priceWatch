import Link from "next/link";
import { redirect } from "next/navigation";
import { PushControls } from "@/components/PushControls";
import { callApi, sessionToken } from "@/lib/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Meldingen - PriceWatch" };

interface Channel {
  id: string;
  type: "EMAIL" | "WEB_PUSH";
  destination: string;
  enabled: boolean;
  devices?: number;
}
interface Delivery {
  id: string;
  kind: string;
  status: string;
  channel: { type: string; destination: string };
  errorMessage: string | null;
  createdAt: string;
}

const KIND: Record<string, string> = {
  PRICE_ALERT: "Prijsalert",
  DAILY_REPORT: "Dagrapport",
  SYSTEM_ERROR: "Systeemfout",
  TEST: "Test",
};
const STATUS: Record<string, string> = {
  SENT: "Verstuurd",
  FAILED: "Mislukt",
  PENDING: "Wachtend",
};

export default async function NotificationsPage() {
  const token = await sessionToken();
  if (!token) redirect("/login?next=/meldingen");
  const [channels, key, logs] = await Promise.all([
    callApi<Channel[]>("/api/notifications/channels", { token }),
    callApi("/api/push/vapid-public-key", { token }),
    callApi<{ data: Delivery[] }>("/api/notifications/logs?pageSize=10", { token }),
  ]);
  if (channels.status === 401) redirect("/login?next=/meldingen");

  return (
    <main className="container">
      <header>
        <h1>Meldingen</h1>
        <p className="muted">
          <Link href="/">Overzicht</Link> · <Link href="/alerts">Alerts</Link>
        </p>
      </header>

      <section className="card" aria-labelledby="push-title">
        <h2 id="push-title">Pushmeldingen op dit toestel</h2>
        <PushControls pushConfigured={key.status === 200} />
      </section>

      <section className="card" aria-labelledby="channels-title">
        <h2 id="channels-title">Kanalen</h2>
        <ul className="status-list">
          {(channels.body ?? []).map((c) => (
            <li key={c.id}>
              <span>
                {c.type === "EMAIL"
                  ? `E-mail: ${c.destination}`
                  : `Push (${c.devices ?? 0} toestel(len))`}
              </span>
              <span className={c.enabled ? "badge badge-up" : "badge badge-down"}>
                {c.enabled ? "Actief" : "Uit"}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="card" aria-labelledby="log-title">
        <h2 id="log-title">Laatste leveringen</h2>
        {(logs.body?.data ?? []).length === 0 ? (
          <p className="muted">Nog geen meldingen verstuurd.</p>
        ) : (
          <ul className="status-list">
            {logs.body!.data.map((l) => (
              <li key={l.id}>
                <span>
                  {KIND[l.kind] ?? l.kind} · {l.channel.type === "EMAIL" ? "e-mail" : "push"} ·{" "}
                  {new Date(l.createdAt).toLocaleString("nl-BE", { timeZone: "Europe/Brussels" })}
                  {l.errorMessage && <span className="muted"> - {l.errorMessage}</span>}
                </span>
                <span className={l.status === "SENT" ? "badge badge-up" : "badge badge-down"}>
                  {STATUS[l.status] ?? l.status}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
