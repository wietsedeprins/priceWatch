"use client";

import { useEffect, useRef, useState } from "react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { seriesCountries, toChartRows, type PricePoint } from "@/lib/chart";
import { apiCall } from "@/lib/client";
import { COUNTRY_LABELS, euro, shortDate, type Country } from "@/lib/format";

const COLORS: Record<Country, string> = {
  BE: "#2563eb",
  NL: "#ea580c",
  DE: "#16a34a",
  FR: "#9333ea",
};
const RANGES = [30, 90, 180, 365] as const;

const money = (n: number) => euro(n.toFixed(2));

/** Lowest verified total price per day and country (Recharts), with country and range filters. */
export function PriceChart({
  productId,
  countries,
  initial,
}: {
  productId: string;
  countries: Country[];
  initial: PricePoint[];
}) {
  const [days, setDays] = useState<number>(90);
  const [country, setCountry] = useState<Country | "ALL">("ALL");
  const [points, setPoints] = useState<PricePoint[]>(initial);
  const [error, setError] = useState<string | null>(null);
  // The first render uses the server-rendered series; fetch only when a filter changes.
  const firstRun = useRef(true);

  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    const qs = new URLSearchParams({
      days: String(days),
      ...(country !== "ALL" ? { country } : {}),
    });
    void apiCall<{ points: PricePoint[] }>(`products/${productId}/price-series?${qs}`).then((r) => {
      if (r.ok && r.data) {
        setPoints(r.data.points);
        setError(null);
      } else setError(r.error);
    });
  }, [days, country, productId]);

  const rows = toChartRows(points);
  const lines = seriesCountries(points);

  return (
    <div className="stack">
      <div className="inline-form">
        <label>
          Periode{" "}
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {RANGES.map((d) => (
              <option key={d} value={d}>
                {d} dagen
              </option>
            ))}
          </select>
        </label>
        <label>
          Land{" "}
          <select value={country} onChange={(e) => setCountry(e.target.value as Country | "ALL")}>
            <option value="ALL">Alle landen</option>
            {countries.map((c) => (
              <option key={c} value={c}>
                {COUNTRY_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {rows.length === 0 ? (
        <p className="muted">Nog geen geverifieerde prijzen in deze periode.</p>
      ) : (
        <div className="chart" role="img" aria-label="Prijsverloop per land">
          <ResponsiveContainer width="100%" height={280}>
            <LineChart data={rows} margin={{ top: 8, right: 16, bottom: 0, left: 8 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis dataKey="date" tickFormatter={shortDate} stroke="var(--muted)" fontSize={12} />
              <YAxis
                stroke="var(--muted)"
                fontSize={12}
                width={80}
                domain={["auto", "auto"]}
                tickFormatter={(v: number) => money(v)}
              />
              <Tooltip
                formatter={(value) => money(Number(value))}
                labelFormatter={(label) => shortDate(String(label))}
              />
              <Legend />
              {lines.map((c) => (
                <Line
                  key={c}
                  type="monotone"
                  dataKey={c}
                  name={COUNTRY_LABELS[c]}
                  stroke={COLORS[c]}
                  strokeWidth={2}
                  dot={rows.length < 40}
                  connectNulls
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
