import { AppShell } from "@/components/AppShell";
import { ProductForm } from "@/components/ProductForm";
import { apiGet } from "@/lib/session";
import type { ProductDetail } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata = { title: "Product wijzigen - PriceWatch" };

export default async function EditProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const p = await apiGet<ProductDetail>(
    `/api/products/${encodeURIComponent(id)}`,
    `/producten/${id}/bewerken`,
  );
  if (!p) return null;
  return (
    <AppShell title={`${p.name} wijzigen`}>
      <section className="card">
        <ProductForm
          initial={{
            id: p.id,
            name: p.name,
            brand: p.brand,
            model: p.model,
            category: p.category,
            condition: p.condition,
            countries: p.countries,
            frequency: p.frequency,
          }}
        />
      </section>
    </AppShell>
  );
}
