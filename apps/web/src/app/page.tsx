import { getApiHealth } from "@/lib/api";

export const dynamic = "force-dynamic";

const LABELS: Record<string, string> = { database: "Database", redis: "Queue (Redis)" };

export default async function HomePage() {
  const health = await getApiHealth();

  return (
    <main className="container">
      <header>
        <h1>PriceWatch</h1>
        <p className="muted">Prijsmonitoring voor BE · NL · DE · FR</p>
      </header>

      <section className="card" aria-labelledby="status-title">
        <h2 id="status-title">Systeemstatus</h2>
        {health ? (
          <ul className="status-list">
            <li>
              <span>API</span>
              <StatusBadge
                up={health.status === "ok"}
                label={health.status === "ok" ? "OK" : "Verminderd"}
              />
            </li>
            {Object.entries(health.checks).map(([name, state]) => (
              <li key={name}>
                <span>{LABELS[name] ?? name}</span>
                <StatusBadge
                  up={state === "up"}
                  label={state === "up" ? "Bereikbaar" : "Niet bereikbaar"}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p>
            <StatusBadge up={false} label="API niet bereikbaar" />
          </p>
        )}
      </section>

      <section className="card">
        <h2>In opbouw</h2>
        <p className="muted">
          Productbeheer, prijsgrafieken en meldingen worden in de volgende sprints toegevoegd.
        </p>
      </section>
    </main>
  );
}

function StatusBadge({ up, label }: { up: boolean; label: string }) {
  return <span className={up ? "badge badge-up" : "badge badge-down"}>{label}</span>;
}
