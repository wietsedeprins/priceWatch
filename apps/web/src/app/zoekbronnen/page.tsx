import { ActionButton } from "@/components/Actions";
import { AppShell, Badge } from "@/components/AppShell";
import { CHECK_STATUS, dateTime } from "@/lib/format";
import { apiGet, type Me } from "@/lib/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Zoekbronnen - PriceWatch" };

interface Source {
  id: string;
  name: string;
  type: string;
  country: string | null;
  priority: number;
  enabled: boolean;
  runs: number;
  completed: number;
  partial: number;
  failed: number;
  resultsAccepted: number;
  lastRunAt: string | null;
}

interface SearchStatus {
  runningChecks: { id: string; productId: string; trigger: string; startedAt: string }[];
  recentSearches: {
    id: string;
    productName: string;
    source: string | null;
    country: string;
    status: string;
    resultsFound: number;
    resultsAccepted: number;
    errorMessage: string | null;
    startedAt: string | null;
  }[];
}

const TYPES: Record<string, string> = {
  SEARCH_API: "Zoek-API",
  RETAILER_API: "Retailer-API",
  PRODUCT_FEED: "Productfeed",
  JSON_LD: "JSON-LD (webpagina)",
  BROWSER: "Browser (JavaScript)",
};

export default async function SearchSourcesPage() {
  const [sources, status, me] = await Promise.all([
    apiGet<{ data: Source[] }>("/api/search-sources?days=7", "/zoekbronnen"),
    apiGet<SearchStatus>("/api/search-status?limit=25", "/zoekbronnen"),
    apiGet<Me>("/api/auth/me", "/zoekbronnen"),
  ]);
  const admin = me?.role === "ADMIN";

  return (
    <AppShell title="Zoekbronnen">
      <section className="card" aria-labelledby="sources-title">
        <h2 id="sources-title">Bronnen (laatste 7 dagen)</h2>
        <p className="muted small">
          Volgorde: zoek-API → officiële feeds en retailer-API&apos;s → JSON-LD → browser.
          Robots.txt, limieten per domein en CAPTCHA/aanmelding worden altijd gerespecteerd.
        </p>
        {(sources?.data ?? []).length === 0 ? (
          <p className="muted">
            Nog geen bronnen gebruikt. Ze verschijnen na de eerste zoekopdracht.
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Bron</th>
                  <th>Type</th>
                  <th className="num">Zoekopdrachten</th>
                  <th className="num">Mislukt</th>
                  <th className="num">Aanbiedingen</th>
                  <th>Laatst</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {sources!.data.map((s) => (
                  <tr key={s.id}>
                    <td>
                      {s.name}
                      {s.country && <span className="muted"> ({s.country})</span>}
                    </td>
                    <td>{TYPES[s.type] ?? s.type}</td>
                    <td className="num">{s.runs}</td>
                    <td className="num">{s.failed}</td>
                    <td className="num">{s.resultsAccepted}</td>
                    <td className="small">{dateTime(s.lastRunAt)}</td>
                    <td>
                      {admin ? (
                        <ActionButton
                          path={`search-sources/${s.id}`}
                          method="PATCH"
                          body={{ enabled: !s.enabled }}
                          label={s.enabled ? "Uitschakelen" : "Inschakelen"}
                          variant="secondary"
                        />
                      ) : (
                        <Badge tone={s.enabled ? "up" : "neutral"}>
                          {s.enabled ? "Actief" : "Uit"}
                        </Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="runs-title">
        <h2 id="runs-title">Recente zoekopdrachten</h2>
        {(status?.runningChecks ?? []).length > 0 && (
          <p>
            <Badge tone="neutral">{status!.runningChecks.length} controle(s) bezig</Badge>
          </p>
        )}
        {(status?.recentSearches ?? []).length === 0 ? (
          <p className="muted">Nog geen zoekopdrachten.</p>
        ) : (
          <ul className="status-list">
            {status!.recentSearches.map((r) => (
              <li key={r.id}>
                <span>
                  {r.productName} · {r.source ?? "onbekende bron"} · {r.country} ·{" "}
                  {r.resultsAccepted}/{r.resultsFound} geaccepteerd
                  <span className="muted"> · {dateTime(r.startedAt)}</span>
                  {r.errorMessage && <span className="muted"> · {r.errorMessage}</span>}
                </span>
                <Badge
                  tone={
                    r.status === "FAILED" ? "down" : r.status === "COMPLETED" ? "up" : "neutral"
                  }
                >
                  {CHECK_STATUS[r.status] ?? r.status}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
    </AppShell>
  );
}
