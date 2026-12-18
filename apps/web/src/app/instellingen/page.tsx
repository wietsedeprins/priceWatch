import { AppShell } from "@/components/AppShell";
import { SettingsForm } from "@/components/SettingsForms";
import { apiGet } from "@/lib/session";
import type { Settings } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata = { title: "Instellingen - PriceWatch" };

export default async function SettingsPage() {
  const s = await apiGet<Settings>("/api/settings", "/instellingen");
  if (!s) return null;
  return (
    <AppShell title="Instellingen">
      <section className="card">
        <p className="muted">
          Aangemeld als {s.email}. Valuta EUR · maximaal {s.productLimit} actieve producten (
          {s.activeProducts} in gebruik).
        </p>
        <SettingsForm
          initial={{
            name: s.name,
            timezone: s.timezone,
            dailyCheckTime: s.dailyCheckTime,
            dailyReport: s.dailyReport,
          }}
        />
      </section>
    </AppShell>
  );
}
