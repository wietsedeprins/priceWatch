"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { apiCall } from "@/lib/client";
import { euro, RULE_LABELS } from "@/lib/format";

export interface Rule {
  type: string;
  thresholdPrice: string | null;
  percentage: string | null;
  enabled: boolean;
}

const TYPES = [
  "BELOW_THRESHOLD",
  "EQUALS_THRESHOLD",
  "PERCENTAGE_DROP",
  "NEW_LOWEST_PRICE",
  "NEW_OFFER",
] as const;

/** Price rules of a product: one rule per type (upsert), switchable on/off. */
export function ThresholdControls({ productId, rules }: { productId: string; rules: Rule[] }) {
  const router = useRouter();
  const [type, setType] = useState<(typeof TYPES)[number]>("BELOW_THRESHOLD");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    const r = await apiCall(`products/${productId}/threshold`, "POST", body);
    setBusy(false);
    if (!r.ok) setError(r.error);
    else router.refresh();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("value") ?? "")
      .trim()
      .replace(",", ".");
    if (type === "BELOW_THRESHOLD" || type === "EQUALS_THRESHOLD")
      void save({ type, thresholdPrice: value });
    else if (type === "PERCENTAGE_DROP") void save({ type, percentage: value });
    else void save({ type });
  }

  const needsValue = type !== "NEW_LOWEST_PRICE" && type !== "NEW_OFFER";
  return (
    <div className="stack">
      {rules.length === 0 ? (
        <p className="muted">Nog geen prijsregels.</p>
      ) : (
        <ul className="status-list">
          {rules.map((r) => (
            <li key={r.type}>
              <span>
                {RULE_LABELS[r.type] ?? r.type}
                {r.thresholdPrice && <strong> {euro(r.thresholdPrice)}</strong>}
                {r.percentage && <strong> {r.percentage.replace(".", ",")}%</strong>}
              </span>
              <label className="check">
                <input
                  type="checkbox"
                  checked={r.enabled}
                  disabled={busy}
                  aria-label={`${RULE_LABELS[r.type]} ${r.enabled ? "uitschakelen" : "inschakelen"}`}
                  onChange={() =>
                    void save({
                      type: r.type,
                      enabled: !r.enabled,
                      ...(r.thresholdPrice ? { thresholdPrice: r.thresholdPrice } : {}),
                      ...(r.percentage ? { percentage: r.percentage } : {}),
                    })
                  }
                />
                Actief
              </label>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={submit} className="inline-form">
        <select
          value={type}
          onChange={(e) => setType(e.target.value as (typeof TYPES)[number])}
          aria-label="Regeltype"
        >
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {RULE_LABELS[t]}
            </option>
          ))}
        </select>
        {needsValue && (
          <input
            key={type}
            name="value"
            required
            inputMode="decimal"
            pattern="\d{1,9}([.,]\d{1,2})?"
            placeholder={type === "PERCENTAGE_DROP" ? "bv. 10" : "bv. 249,00"}
            aria-label={type === "PERCENTAGE_DROP" ? "Percentage" : "Doelprijs in euro"}
          />
        )}
        <button type="submit" disabled={busy}>
          Regel opslaan
        </button>
      </form>
      <p className="muted small">
        Alerts gebruiken de totaalprijs (prijs + verzending, levering in België). Aanbiedingen met
        onbekende verzendkosten activeren nooit een alert.
      </p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </div>
  );
}
