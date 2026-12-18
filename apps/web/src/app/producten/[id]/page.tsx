import Link from "next/link";
import { ActionButton } from "@/components/Actions";
import { AppShell, Badge, Stat } from "@/components/AppShell";
import { PriceChart } from "@/components/PriceChart";
import { ThresholdControls } from "@/components/ThresholdControls";
import {
  CHECK_STATUS,
  COUNTRY_LABELS,
  dateTime,
  euro,
  isWebUrl,
  percent,
  type Country,
} from "@/lib/format";
import { apiGet } from "@/lib/session";
import type { Check, Offer, Paginated, PriceSeries, ProductDetail } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata = { title: "Product - PriceWatch" };

export default async function ProductPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ land?: string }>;
}) {
  const { id } = await params;
  const { land } = await searchParams;
  const safeId = encodeURIComponent(id);
  const here = `/producten/${id}`;
  const p = await apiGet<ProductDetail>(`/api/products/${safeId}`, here);
  if (!p) return null;
  const country = p.countries.includes(land as Country) ? (land as Country) : undefined;
  const [offers, series, checks] = await Promise.all([
    apiGet<Paginated<Offer>>(
      `/api/products/${safeId}/offers?pageSize=50${country ? `&country=${country}` : ""}`,
      here,
    ),
    apiGet<PriceSeries>(`/api/products/${safeId}/price-series?days=90`, here),
    apiGet<Paginated<Check>>(`/api/products/${safeId}/checks?pageSize=5`, here),
  ]);
  const stats = p.priceStats;
  const threshold = p.rules.find((r) => r.enabled && r.thresholdPrice)?.thresholdPrice ?? null;

  return (
    <AppShell
      title={p.name}
      actions={
        <>
          {p.active && (
            <ActionButton
              path={`products/${p.id}/check`}
              label="Controleer nu"
              doneMessage="Controle ingepland."
            />
          )}
          <Link className="button secondary" href={`/producten/${p.id}/bewerken`}>
            Wijzigen
          </Link>
          {p.active ? (
            <ActionButton
              path={`products/${p.id}`}
              method="DELETE"
              label="Deactiveren"
              variant="danger"
              confirm="Dit product niet langer volgen? De prijshistoriek blijft bewaard."
            />
          ) : (
            <ActionButton
              path={`products/${p.id}`}
              method="PATCH"
              body={{ active: true }}
              label="Opnieuw activeren"
            />
          )}
        </>
      }
    >
      <p className="muted">
        {[p.brand, p.model].filter(Boolean).join(" · ")}
        {p.identifiers.length > 0 &&
          ` · ${p.identifiers.map((i) => `${i.type} ${i.value}`).join(", ")}`}
        {" · "}
        {p.frequency === "DAILY" ? "dagelijks gecontroleerd" : "alleen handmatig"}
        {!p.active && (
          <>
            {" · "}
            <Badge tone="neutral">Gedeactiveerd</Badge>
          </>
        )}
      </p>

      <section className="stats" aria-label="Prijsstatistiek">
        <Stat
          label="Beste totaalprijs"
          value={euro(stats?.bestTotalPrice)}
          hint={
            p.bestVerifiedOffer
              ? `${p.bestVerifiedOffer.retailer.name} (${p.bestVerifiedOffer.country})`
              : undefined
          }
        />
        <Stat
          label="Wijziging"
          value={percent(stats?.changePercent)}
          hint={stats?.previousBestPrice ? `vorige: ${euro(stats.previousBestPrice)}` : undefined}
        />
        <Stat label="Laagste ooit" value={euro(stats?.lowestEver)} />
        <Stat label="Doelprijs" value={euro(threshold)} />
        <Stat
          label="Laatste controle"
          value={dateTime(stats?.lastCheckedAt)}
          hint={stats ? CHECK_STATUS[stats.lastCheckStatus] : "Nog niet gecontroleerd"}
        />
      </section>

      <section className="card" aria-labelledby="chart-title">
        <h2 id="chart-title">Prijsverloop</h2>
        <PriceChart productId={p.id} countries={p.countries} initial={series?.points ?? []} />
      </section>

      <section className="card" aria-labelledby="offers-title">
        <h2 id="offers-title">Aanbiedingen ({offers?.pagination.total ?? 0})</h2>
        <nav className="chips" aria-label="Filter op land">
          <Link href={here} aria-current={!country ? "page" : undefined}>
            Alle
          </Link>
          {p.countries.map((c) => (
            <Link
              key={c}
              href={`${here}?land=${c}`}
              aria-current={country === c ? "page" : undefined}
            >
              {COUNTRY_LABELS[c]}
            </Link>
          ))}
        </nav>
        {(offers?.data ?? []).length === 0 ? (
          <p className="muted">Nog geen aanbiedingen gevonden.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Winkel</th>
                  <th>Land</th>
                  <th className="num">Prijs</th>
                  <th className="num">Verzending</th>
                  <th className="num">Totaal</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {offers!.data.map((o) => (
                  <tr key={o.id}>
                    <td>
                      {isWebUrl(o.url) ? (
                        <a href={o.url} target="_blank" rel="noopener noreferrer nofollow">
                          {o.retailer.name}
                        </a>
                      ) : (
                        o.retailer.name
                      )}
                    </td>
                    <td>{o.country}</td>
                    <td className="num">{euro(o.productPrice)}</td>
                    <td className="num">
                      {o.shippingKnown ? euro(o.shippingCost) : <Badge tone="down">Onbekend</Badge>}
                    </td>
                    <td className="num">
                      <strong>{euro(o.totalPrice)}</strong>
                    </td>
                    <td className="small">
                      {o.verified ? "Geverifieerd" : "Niet geverifieerd"}
                      {o.inStock === false && " · niet op voorraad"}
                      <div className="muted">{dateTime(o.lastCheckedAt)}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small">
          Totaal = prijs + verzending + verplichte kosten, levering in België.
        </p>
      </section>

      <section className="card" aria-labelledby="rules-title">
        <h2 id="rules-title">Prijsregels</h2>
        <ThresholdControls productId={p.id} rules={p.rules} />
      </section>

      <section className="card" aria-labelledby="checks-title">
        <h2 id="checks-title">Laatste controles</h2>
        {(checks?.data ?? []).length === 0 ? (
          <p className="muted">Nog geen controles.</p>
        ) : (
          <ul className="status-list">
            {checks!.data.map((c) => (
              <li key={c.id}>
                <span>
                  {dateTime(c.startedAt)} · {c.trigger === "DAILY" ? "dagelijks" : "handmatig"} ·{" "}
                  {c.offersEligible}/{c.offersFound} bruikbare aanbiedingen
                  {c.alertsCreated > 0 && ` · ${c.alertsCreated} alert(s)`}
                  {c.errorMessage && <span className="muted"> · {c.errorMessage}</span>}
                </span>
                <Badge
                  tone={
                    c.status === "FAILED" ? "down" : c.status === "COMPLETED" ? "up" : "neutral"
                  }
                >
                  {CHECK_STATUS[c.status] ?? c.status}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
    </AppShell>
  );
}
