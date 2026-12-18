import { AppShell, Badge } from "@/components/AppShell";
import { PushControls } from "@/components/PushControls";
import { ChannelManager, type Channel } from "@/components/SettingsForms";
import { dateTime } from "@/lib/format";
import { apiGet, callApi, sessionToken } from "@/lib/session";
import type { Paginated, Settings } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata = { title: "Meldingen - PriceWatch" };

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
  const [channels, settings, logs] = await Promise.all([
    apiGet<Channel[]>("/api/notifications/channels", "/meldingen"),
    apiGet<Settings>("/api/settings", "/meldingen"),
    apiGet<Paginated<Delivery>>("/api/notifications/logs?pageSize=10", "/meldingen"),
  ]);
  // 503 = Web Push not configured on the server (not an error for the page).
  const key = await callApi("/api/push/vapid-public-key", { token: await sessionToken() });

  return (
    <AppShell title="Meldingen">
      <section className="card" aria-labelledby="push-title">
        <h2 id="push-title">Pushmeldingen op dit toestel</h2>
        <PushControls pushConfigured={key.status === 200} />
      </section>

      <section className="card" aria-labelledby="channels-title">
        <h2 id="channels-title">Kanalen</h2>
        <ChannelManager channels={channels ?? []} dailyReport={settings?.dailyReport ?? false} />
      </section>

      <section className="card" aria-labelledby="log-title">
        <h2 id="log-title">Laatste leveringen</h2>
        {(logs?.data ?? []).length === 0 ? (
          <p className="muted">Nog geen meldingen verstuurd.</p>
        ) : (
          <ul className="status-list">
            {logs!.data.map((l) => (
              <li key={l.id}>
                <span>
                  {KIND[l.kind] ?? l.kind} · {l.channel.type === "EMAIL" ? "e-mail" : "push"} ·{" "}
                  {dateTime(l.createdAt)}
                  {l.errorMessage && <span className="muted"> - {l.errorMessage}</span>}
                </span>
                <Badge
                  tone={l.status === "SENT" ? "up" : l.status === "FAILED" ? "down" : "neutral"}
                >
                  {STATUS[l.status] ?? l.status}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
    </AppShell>
  );
}
