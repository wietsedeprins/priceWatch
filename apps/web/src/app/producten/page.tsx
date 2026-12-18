import Link from "next/link";
import { AppShell, Badge } from "@/components/AppShell";
import { COUNTRIES, COUNTRY_LABELS, euro, RULE_LABELS, type Country } from "@/lib/format";
import { apiGet } from "@/lib/session";
import type { Paginated, Product, SavingsReport, Settings } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata = { title: "Producten - PriceWatch" };

type Search = { q?: string; land?: string; status?: string };

export default async function ProductsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const country = COUNTRIES.includes(sp.land as Country) ? (sp.land as Country) : undefined;
  const status = sp.status === "inactief" ? "false" : sp.status === "alle" ? undefined : "true";
  const qs = new URLSearchParams({ pageSize: "100" });
  if (status) qs.set("active", status);
  if (country) qs.set("country", country);
  if (sp.q?.trim()) qs.set("q", sp.q.trim().slice(0, 100));
  const [list, report, settings] = await Promise.all([
    apiGet<Paginated<Product>>(`/api/products?${qs}`, "/producten"),
    apiGet<SavingsReport>("/api/reports/savings?days=30", "/producten"),
    apiGet<Settings>("/api/settings", "/producten"),
  ]);
  const best = new Map((report?.products ?? []).map((p) => [p.productId, p]));
  const full = (settings?.activeProducts ?? 0) >= (settings?.productLimit ?? 25);

  return (
    <AppShell
      title="Producten"
      actions={
        full ? (
          <span className="muted">
            Limiet van {settings?.productLimit} actieve producten bereikt
          </span>
        ) : (
          <Link className="button" href="/producten/nieuw">
            Product toevoegen
          </Link>
        )
      }
    >
      <p className="muted">
        {settings?.activeProducts ?? 0} van {settings?.productLimit ?? 25} actieve producten
      </p>
      <form className="inline-form filters" method="get">
        <input
          name="q"
          defaultValue={sp.q ?? ""}
          placeholder="Zoek op naam, merk, model of EAN"
          aria-label="Zoeken"
        />
        <select name="land" defaultValue={country ?? ""} aria-label="Land">
          <option value="">Alle landen</option>
          {COUNTRIES.map((c) => (
            <option key={c} value={c}>
              {COUNTRY_LABELS[c]}
            </option>
          ))}
        </select>
        <select name="status" defaultValue={sp.status ?? "actief"} aria-label="Status">
          <option value="actief">Actief</option>
          <option value="inactief">Gedeactiveerd</option>
          <option value="alle">Alle</option>
        </select>
        <button type="submit" className="secondary">
          Filteren
        </button>
      </form>

      {(list?.data ?? []).length === 0 ? (
        <section className="card">
          <p className="muted">Geen producten gevonden.</p>
        </section>
      ) : (
        <div className="table-wrap card">
          <table>
            <thead>
              <tr>
                <th>Product</th>
                <th>Landen</th>
                <th className="num">Beste prijs</th>
                <th>Regels</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {list!.data.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link href={`/producten/${p.id}`}>{p.name}</Link>
                    <div className="muted small">
                      {[p.brand, p.model].filter(Boolean).join(" · ")}
                    </div>
                  </td>
                  <td>{p.countries.join(", ")}</td>
                  <td className="num">{euro(best.get(p.id)?.currentBestPrice)}</td>
                  <td className="small">
                    {p.rules
                      .filter((r) => r.enabled)
                      .map((r) => RULE_LABELS[r.type] ?? r.type)
                      .join(", ") || "—"}
                  </td>
                  <td>
                    <Badge tone={p.active ? "up" : "neutral"}>
                      {p.active ? "Actief" : "Gedeactiveerd"}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </AppShell>
  );
}
