import { AppShell } from "@/components/AppShell";
import { ProductForm } from "@/components/ProductForm";
import { apiGet } from "@/lib/session";
import type { Settings } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata = { title: "Product toevoegen - PriceWatch" };

export default async function NewProductPage() {
  const settings = await apiGet<Settings>("/api/settings", "/producten/nieuw");
  const full = (settings?.activeProducts ?? 0) >= (settings?.productLimit ?? 25);
  return (
    <AppShell title="Product toevoegen">
      <section className="card">
        {full && (
          <p role="alert" className="error">
            Je volgt al {settings?.productLimit} actieve producten (maximum). Deactiveer eerst een
            product.
          </p>
        )}
        <p className="muted">
          Een EAN geeft de betrouwbaarste vergelijking. Twijfelachtige varianten (andere capaciteit,
          maat of EAN) worden automatisch geweigerd.
        </p>
        <ProductForm limitReached={full} />
      </section>
    </AppShell>
  );
}
