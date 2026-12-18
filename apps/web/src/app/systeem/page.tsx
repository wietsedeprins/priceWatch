import { AppShell, Badge, Stat } from "@/components/AppShell";
import { CHECK_STATUS, dateTime } from "@/lib/format";
import { apiGet } from "@/lib/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Systeem - PriceWatch" };

interface SystemStatus {
  status: "ok" | "degraded";
  version: string;
  timestamp: string;
  services: Record<string, "up" | "down">;
  queue: Record<string, number> | null;
  schedule: { dailyCheckTime: string; timezone: string; lastDailyCheckAt: string | null };
  products: { active: number; limit: number };
  checksLast24h: Record<string, number>;
  notificationsLast24h: Record<string, number>;
  outboxBacklog: number;
}

const SERVICES: Record<string, string> = {
  database: "Database (PostgreSQL)",
  redis: "Queue (Redis)",
};
const QUEUE: Record<string, string> = {
  waiting: "Wachtend",
  active: "Bezig",
  delayed: "Uitgesteld",
  failed: "Mislukt",
  completed: "Voltooid",
  prioritized: "Met voorrang",
};
const DELIVERY: Record<string, string> = {
  SENT: "Verstuurd",
  FAILED: "Mislukt",
  PENDING: "Wachtend",
};

function Counts({
  data,
  labels,
}: {
  data: Record<string, number>;
  labels: Record<string, string>;
}) {
  const entries = Object.entries(data);
  if (entries.length === 0) return <p className="muted">Geen.</p>;
  return (
    <ul className="status-list">
      {entries.map(([k, v]) => (
        <li key={k}>
          <span>{labels[k] ?? k}</span>
          <strong>{v}</strong>
        </li>
      ))}
    </ul>
  );
}

export default async function SystemPage() {
  const s = await apiGet<SystemStatus>("/api/system/status", "/systeem");
  if (!s) {
    return (
      <AppShell title="Systeem">
        <section className="card">
          <Badge tone="down">API niet bereikbaar</Badge>
        </section>
      </AppShell>
    );
  }
  return (
    <AppShell title="Systeem">
      <section className="stats">
        <Stat
          label="Status"
          value={
            <Badge tone={s.status === "ok" ? "up" : "down"}>
              {s.status === "ok" ? "OK" : "Verminderd"}
            </Badge>
          }
          hint={`versie ${s.version}`}
        />
        <Stat label="Producten" value={`${s.products.active} / ${s.products.limit}`} />
        <Stat
          label="Dagelijkse controle"
          value={s.schedule.dailyCheckTime}
          hint={s.schedule.timezone}
        />
        <Stat label="Laatste dagelijkse run" value={dateTime(s.schedule.lastDailyCheckAt)} />
        <Stat label="Outbox-achterstand" value={s.outboxBacklog} />
      </section>
      <div className="grid-2">
        <section className="card">
          <h2>Diensten</h2>
          <ul className="status-list">
            <li>
              <span>API</span>
              <Badge tone="up">Bereikbaar</Badge>
            </li>
            {Object.entries(s.services).map(([k, v]) => (
              <li key={k}>
                <span>{SERVICES[k] ?? k}</span>
                <Badge tone={v === "up" ? "up" : "down"}>
                  {v === "up" ? "Bereikbaar" : "Niet bereikbaar"}
                </Badge>
              </li>
            ))}
          </ul>
        </section>
        <section className="card">
          <h2>Wachtrij prijscontroles</h2>
          {s.queue ? (
            <Counts data={s.queue} labels={QUEUE} />
          ) : (
            <p className="muted">Niet beschikbaar.</p>
          )}
        </section>
        <section className="card">
          <h2>Controles (24 u)</h2>
          <Counts data={s.checksLast24h} labels={CHECK_STATUS} />
        </section>
        <section className="card">
          <h2>Meldingen (24 u)</h2>
          <Counts data={s.notificationsLast24h} labels={DELIVERY} />
        </section>
      </div>
      <p className="muted small">Bijgewerkt: {dateTime(s.timestamp)}</p>
    </AppShell>
  );
}
