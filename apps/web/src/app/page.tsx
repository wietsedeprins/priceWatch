import Link from "next/link";
import { ActionButton } from "@/components/Actions";
import { AppShell, Badge, Stat } from "@/components/AppShell";
import { CHECK_STATUS, dateTime, euro, percent, RULE_LABELS } from "@/lib/format";
import { apiGet } from "@/lib/session";
import type { AlertRow, Paginated, SavingsReport, Settings } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata = { title: "Overzicht - PriceWatch" };

export default async function OverviewPage() {
  const [report, settings, alerts] = await Promise.all([
    apiGet<SavingsReport>("/api/reports/savings?days=30", "/"),
    apiGet<Settings>("/api/settings", "/"),
    apiGet<Paginated<AlertRow>>("/api/alerts?active=true&pageSize=5", "/"),
  ]);
  const products = report?.products ?? [];
  const lastChecked = products
    .map((p) => p.lastCheckedAt)
    .filter((d): d is string => Boolean(d))
    .sort()
    .at(-1);

  return (
    <AppShell
      title="Overzicht"
      actions={
        <>
          <Link className="button secondary" href="/producten/nieuw">
            Product toevoegen
          </Link>
          <ActionButton
            path="checks"
            label="Alles nu controleren"
            doneMessage="Controles ingepland."
          />
        </>
      }
    >
      <section className="stats" aria-label="Kerncijfers">
        <Stat
          label="Actieve producten"
          value={`${settings?.activeProducts ?? 0} / ${settings?.productLimit ?? 25}`}
          hint={
            (settings?.activeProducts ?? 0) >= (settings?.productLimit ?? 25)
              ? "Limiet bereikt"
              : undefined
          }
        />
        <Stat label="Onder doelprijs" value={report?.totals.belowThreshold ?? 0} />
        <Stat label="Besparing (30 dagen)" value={euro(report?.totals.savings ?? "0.00")} />
        <Stat label="Actieve alerts" value={alerts?.pagination.total ?? 0} />
        <Stat
          label="Laatste controle"
          value={dateTime(lastChecked)}
          hint={`Dagelijks om ${settings?.dailyCheckTime ?? "07:00"}`}
        />
      </section>

      <section className="card" aria-labelledby="products-title">
        <h2 id="products-title">Producten</h2>
        {products.length === 0 ? (
          <p className="muted">
            Nog geen producten. <Link href="/producten/nieuw">Voeg je eerste product toe.</Link>
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th className="num">Beste prijs</th>
                  <th className="num">Wijziging</th>
                  <th className="num">Doelprijs</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {products.map((p) => (
                  <tr key={p.productId}>
                    <td>
                      <Link href={`/producten/${p.productId}`}>{p.name}</Link>
                    </td>
                    <td className="num">{euro(p.currentBestPrice)}</td>
                    <td className="num">
                      <span className={p.changePercent?.startsWith("-") ? "down-text" : undefined}>
                        {percent(p.changePercent)}
                      </span>
                    </td>
                    <td className="num">{euro(p.thresholdPrice)}</td>
                    <td>
                      {p.belowThreshold ? (
                        <Badge tone="up">Onder doelprijs</Badge>
                      ) : p.lastCheckStatus ? (
                        <Badge tone={p.lastCheckStatus === "FAILED" ? "down" : "neutral"}>
                          {CHECK_STATUS[p.lastCheckStatus] ?? p.lastCheckStatus}
                        </Badge>
                      ) : (
                        <Badge tone="neutral">Nog niet gecontroleerd</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="alerts-title">
        <h2 id="alerts-title">Recente alerts</h2>
        {(alerts?.data ?? []).length === 0 ? (
          <p className="muted">Geen actieve alerts.</p>
        ) : (
          <ul className="status-list">
            {alerts!.data.map((a) => (
              <li key={a.id}>
                <span>
                  <Link href={`/alerts?alert=${a.id}`}>{a.productName}</Link> ·{" "}
                  {RULE_LABELS[a.ruleType] ?? a.ruleType}
                </span>
                <strong>{euro(a.observedPrice)}</strong>
              </li>
            ))}
          </ul>
        )}
      </section>
    </AppShell>
  );
}
