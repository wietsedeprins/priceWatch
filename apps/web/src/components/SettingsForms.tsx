"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { apiCall } from "@/lib/client";

function useSave() {
  const router = useRouter();
  const [state, setState] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function save(
    path: string,
    method: "POST" | "PATCH" | "DELETE",
    body: unknown,
    done: string,
  ) {
    setBusy(true);
    setState(null);
    const r = await apiCall(path, method, body);
    setBusy(false);
    setState(r.ok ? { ok: true, text: done } : { ok: false, text: r.error ?? "Mislukt" });
    if (r.ok) router.refresh();
    return r.ok;
  }
  const feedback = state && (
    <p role={state.ok ? "status" : "alert"} className={state.ok ? "ok-text" : "error"}>
      {state.text}
    </p>
  );
  return { save, busy, feedback };
}

export interface SettingsValues {
  name: string | null;
  timezone: string;
  dailyCheckTime: string;
  dailyReport: boolean;
}

export function SettingsForm({ initial }: { initial: SettingsValues }) {
  const { save, busy, feedback } = useSave();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    const name = String(f.get("name") ?? "").trim();
    await save(
      "settings",
      "PATCH",
      {
        ...(name ? { name } : {}),
        timezone: String(f.get("timezone")),
        dailyCheckTime: String(f.get("dailyCheckTime")),
        dailyReport: f.get("dailyReport") === "on",
      },
      "Instellingen opgeslagen.",
    );
  }
  return (
    <form onSubmit={submit} className="form grid-form">
      <label>
        Naam
        <input name="name" maxLength={120} defaultValue={initial.name ?? ""} />
      </label>
      <label>
        Tijdzone
        <select name="timezone" defaultValue={initial.timezone}>
          {["Europe/Brussels", "Europe/Amsterdam", "Europe/Berlin", "Europe/Paris", "UTC"].map(
            (tz) => (
              <option key={tz}>{tz}</option>
            ),
          )}
        </select>
      </label>
      <label>
        Dagelijkse controle
        <input name="dailyCheckTime" type="time" required defaultValue={initial.dailyCheckTime} />
      </label>
      <label className="check">
        <input name="dailyReport" type="checkbox" defaultChecked={initial.dailyReport} />
        Dagrapport per e-mail (na de dagelijkse controle)
      </label>
      <div className="span-2 form-actions">
        <button type="submit" disabled={busy}>
          Opslaan
        </button>
      </div>
      <div className="span-2">{feedback}</div>
    </form>
  );
}

export interface Channel {
  id: string;
  type: "EMAIL" | "WEB_PUSH";
  destination: string;
  enabled: boolean;
  devices?: number;
}

export function ChannelManager({
  channels,
  dailyReport,
}: {
  channels: Channel[];
  dailyReport: boolean;
}) {
  const { save, busy, feedback } = useSave();
  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const destination = String(new FormData(form).get("email") ?? "").trim();
    if (
      await save(
        "notifications/channels",
        "POST",
        { type: "EMAIL", destination },
        "E-mailadres toegevoegd.",
      )
    ) {
      form.reset();
    }
  }
  return (
    <div className="stack">
      <ul className="status-list">
        {channels.map((c) => (
          <li key={c.id}>
            <span>
              {c.type === "EMAIL"
                ? `E-mail: ${c.destination}`
                : `Push (${c.devices ?? 0} toestel(len))`}
            </span>
            <span className="row-actions">
              <label className="check">
                <input
                  type="checkbox"
                  checked={c.enabled}
                  disabled={busy}
                  onChange={() =>
                    void save(
                      `notifications/channels/${c.id}`,
                      "PATCH",
                      { enabled: !c.enabled },
                      c.enabled ? "Kanaal uitgeschakeld." : "Kanaal ingeschakeld.",
                    )
                  }
                />
                Actief
              </label>
              {c.type === "EMAIL" && channels.filter((x) => x.type === "EMAIL").length > 1 && (
                <button
                  type="button"
                  className="link-button"
                  disabled={busy}
                  onClick={() =>
                    window.confirm(`${c.destination} verwijderen?`) &&
                    void save(
                      `notifications/channels/${c.id}`,
                      "DELETE",
                      undefined,
                      "Kanaal verwijderd.",
                    )
                  }
                >
                  Verwijderen
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="inline-form">
        <input
          name="email"
          type="email"
          required
          placeholder="extra@voorbeeld.be"
          aria-label="Extra e-mailadres"
        />
        <button type="submit" className="secondary" disabled={busy}>
          E-mailadres toevoegen
        </button>
      </form>
      <label className="check">
        <input
          type="checkbox"
          checked={dailyReport}
          disabled={busy}
          onChange={() =>
            void save(
              "settings",
              "PATCH",
              { dailyReport: !dailyReport },
              dailyReport ? "Dagrapport uit." : "Dagrapport aan.",
            )
          }
        />
        Dagrapport per e-mail
      </label>
      {feedback}
    </div>
  );
}
