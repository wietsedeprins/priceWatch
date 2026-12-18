import Link from "next/link";
import { redirect } from "next/navigation";
import { callApi, sessionToken } from "@/lib/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Alerts - PriceWatch" };

interface AlertRow {
  id: string;
  productName: string;
  ruleType: string;
  status: string;
  observedPrice: string;
  thresholdPrice: string | null;
  offer: { url: string; retailer: string; country: string } | null;
  createdAt: string;
}

const RULE: Record<string, string> = {
  BELOW_THRESHOLD: "Onder drempel",
  EQUALS_THRESHOLD: "Drempel bereikt",
  PERCENTAGE_DROP: "Prijsdaling",
  NEW_LOWEST_PRICE: "Nieuwe laagste prijs",
  NEW_OFFER: "Nieuw aanbod",
};
const euro = (v: string) => `€ ${v.replace(".", ",")}`;

export default async function AlertsPage({
  searchParams,
}: {
  searchParams: Promise<{ alert?: string }>;
}) {
  const token = await sessionToken();
  if (!token) redirect("/login?next=/alerts");
  const { alert: highlighted } = await searchParams;
  const res = await callApi<{ data: AlertRow[] }>("/api/alerts?pageSize=50", { token });
  if (res.status === 401) redirect("/login?next=/alerts");
  const alerts = res.body?.data ?? [];

  return (
    <main className="container">
      <header>
        <h1>Alerts</h1>
        <p className="muted">
          <Link href="/">Overzicht</Link> · <Link href="/meldingen">Meldingen</Link>
        </p>
      </header>
      {alerts.length === 0 && (
        <section className="card">
          <p className="muted">Nog geen alerts.</p>
        </section>
      )}
      {alerts.map((a) => (
        <section key={a.id} className={a.id === highlighted ? "card card-highlight" : "card"}>
          <h2>
            {RULE[a.ruleType] ?? a.ruleType}: {a.productName}
          </h2>
          <p>
            Totaalprijs <strong>{euro(a.observedPrice)}</strong>
            {a.thresholdPrice && <> (drempel {euro(a.thresholdPrice)})</>}
            {a.offer && /^https?:\/\//i.test(a.offer.url) && (
              <>
                {" "}
                bij{" "}
                <a href={a.offer.url} rel="noopener noreferrer nofollow" target="_blank">
                  {a.offer.retailer} ({a.offer.country})
                </a>
              </>
            )}
          </p>
          <p className="muted">
            {new Date(a.createdAt).toLocaleString("nl-BE", { timeZone: "Europe/Brussels" })}
          </p>
        </section>
      ))}
    </main>
  );
}
