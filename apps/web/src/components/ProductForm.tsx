"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { apiCall } from "@/lib/client";
import { COUNTRIES, COUNTRY_LABELS, type Country } from "@/lib/format";

export interface ProductFormValues {
  id?: string;
  name: string;
  brand: string | null;
  model: string | null;
  category: string | null;
  condition: "NEW" | "REFURBISHED" | "USED";
  countries: Country[];
  frequency: "DAILY" | "MANUAL";
}

const EMPTY: ProductFormValues = {
  name: "",
  brand: null,
  model: null,
  category: null,
  condition: "NEW",
  countries: [...COUNTRIES],
  frequency: "DAILY",
};

/** Add (with EAN/MPN and threshold) or edit a product. Limits are enforced by the API. */
export function ProductForm({
  initial,
  limitReached,
}: {
  initial?: ProductFormValues;
  limitReached?: boolean;
}) {
  const router = useRouter();
  const editing = Boolean(initial?.id);
  const values = initial ?? EMPTY;
  const [countries, setCountries] = useState<Country[]>(values.countries);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (countries.length === 0) return setError("Kies minstens één land.");
    const f = new FormData(event.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "").trim();
    const body: Record<string, unknown> = {
      name: text("name"),
      brand: text("brand"),
      model: text("model"),
      category: text("category"),
      condition: text("condition"),
      frequency: text("frequency"),
      countries,
    };
    if (!editing) {
      if (text("ean")) body.ean = text("ean");
      if (text("mpn")) body.mpn = text("mpn");
      if (text("thresholdPrice")) body.thresholdPrice = text("thresholdPrice").replace(",", ".");
    }
    setBusy(true);
    const result = editing
      ? await apiCall<{ id: string }>(`products/${initial!.id}`, "PATCH", body)
      : await apiCall<{ id: string }>("products", "POST", body);
    setBusy(false);
    if (!result.ok || !result.data) return setError(result.error ?? "Opslaan mislukt");
    router.push(`/producten/${result.data.id}`);
    router.refresh();
  }

  const toggle = (c: Country) =>
    setCountries((cur) => (cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c]));

  return (
    <form onSubmit={submit} className="form grid-form">
      <label className="span-2">
        Productnaam *
        <input name="name" required minLength={2} maxLength={255} defaultValue={values.name} />
      </label>
      <label>
        Merk
        <input name="brand" maxLength={120} defaultValue={values.brand ?? ""} />
      </label>
      <label>
        Model
        <input name="model" maxLength={120} defaultValue={values.model ?? ""} />
      </label>
      {!editing && (
        <>
          <label>
            EAN / GTIN
            <input
              name="ean"
              inputMode="numeric"
              pattern="\d{8,14}"
              placeholder="bv. 4548736132610"
            />
          </label>
          <label>
            Fabrikantcode (MPN)
            <input name="mpn" maxLength={64} />
          </label>
        </>
      )}
      <label>
        Categorie
        <input name="category" maxLength={120} defaultValue={values.category ?? ""} />
      </label>
      <label>
        Conditie
        <select name="condition" defaultValue={values.condition}>
          <option value="NEW">Nieuw</option>
          <option value="REFURBISHED">Refurbished</option>
          <option value="USED">Tweedehands</option>
        </select>
      </label>
      <label>
        Controle
        <select name="frequency" defaultValue={values.frequency}>
          <option value="DAILY">Dagelijks (07:00)</option>
          <option value="MANUAL">Alleen handmatig</option>
        </select>
      </label>
      {!editing && (
        <label>
          Doelprijs (totaal incl. verzending)
          <input
            name="thresholdPrice"
            inputMode="decimal"
            pattern="\d{1,9}([.,]\d{1,2})?"
            placeholder="bv. 299,00"
          />
        </label>
      )}
      <fieldset className="span-2 countries">
        <legend>Landen</legend>
        {COUNTRIES.map((c) => (
          <label key={c} className="check">
            <input type="checkbox" checked={countries.includes(c)} onChange={() => toggle(c)} />
            {COUNTRY_LABELS[c]}
          </label>
        ))}
      </fieldset>
      {error && (
        <p role="alert" className="error span-2">
          {error}
        </p>
      )}
      <div className="span-2 form-actions">
        <button type="submit" disabled={busy || (!editing && limitReached)}>
          {busy ? "Opslaan…" : editing ? "Wijzigingen opslaan" : "Product toevoegen"}
        </button>
      </div>
    </form>
  );
}
