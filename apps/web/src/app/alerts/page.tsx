import Link from "next/link";
import { ActionButton } from "@/components/Actions";
import { AppShell, Badge } from "@/components/AppShell";
import { ALERT_STATUS, dateTime, euro, isWebUrl, RULE_LABELS } from "@/lib/format";
import { apiGet } from "@/lib/session";
import type { AlertRow, Paginated } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata = { title: "Alerts - PriceWatch" };

export default async function AlertsPage({
  searchParams,
}: {
  searchParams: Promise<{ alert?: string; toon?: string }>;
}) {
  const { alert: highlighted, toon } = await searchParams;
  const all = toon === "alle";
  const res = await apiGet<Paginated<AlertRow>>(
    `/api/alerts?pageSize=50${all ? "" : "&active=true"}`,
    "/alerts",
  );
  const alerts = res?.data ?? [];

  return (
    <AppShell title="Alerts">
      <nav className="chips" aria-label="Filter">
        <Link href="/alerts" aria-current={!all ? "page" : undefined}>
          Actief
        </Link>
        <Link href="/alerts?toon=alle" aria-current={all ? "page" : undefined}>
          Alle
        </Link>
      </nav>
      {alerts.length === 0 && (
        <section className="card">
          <p className="muted">{all ? "Nog geen alerts." : "Geen actieve alerts."}</p>
        </section>
      )}
      {alerts.map((a) => (
        <section key={a.id} className={a.id === highlighted ? "card card-highlight" : "card"}>
          <div className="card-head">
            <h2>
              {RULE_LABELS[a.ruleType] ?? a.ruleType}:{" "}
              <Link href={`/producten/${a.productId}`}>{a.productName}</Link>
            </h2>
            <Badge tone={a.resolvedAt ? "neutral" : a.status === "FAILED" ? "down" : "up"}>
              {ALERT_STATUS[a.status] ?? a.status}
            </Badge>
          </div>
          <p>
            Totaalprijs <strong>{euro(a.observedPrice)}</strong>
            {a.thresholdPrice && <> (doelprijs {euro(a.thresholdPrice)})</>}
            {a.offer && isWebUrl(a.offer.url) && (
              <>
                {" "}
                bij{" "}
                <a href={a.offer.url} rel="noopener noreferrer nofollow" target="_blank">
                  {a.offer.retailer} ({a.offer.country})
                </a>
              </>
            )}
          </p>
          <div className="card-head">
            <span className="muted">{dateTime(a.createdAt)}</span>
            {!a.resolvedAt && (
              <ActionButton
                path={`alerts/${a.id}/resolve`}
                label="Afhandelen"
                variant="secondary"
              />
            )}
          </div>
        </section>
      ))}
    </AppShell>
  );
}
