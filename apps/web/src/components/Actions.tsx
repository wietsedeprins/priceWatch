"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { apiCall } from "@/lib/client";

/** A button that performs one API mutation and refreshes the server-rendered page. */
export function ActionButton({
  path,
  method = "POST",
  body,
  label,
  busyLabel = "Bezig…",
  doneMessage,
  confirm,
  variant = "primary",
  redirectTo,
}: {
  path: string;
  method?: "POST" | "PATCH" | "DELETE";
  body?: unknown;
  label: string;
  busyLabel?: string;
  doneMessage?: string;
  confirm?: string;
  variant?: "primary" | "secondary" | "danger";
  redirectTo?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function run() {
    if (confirm && !window.confirm(confirm)) return;
    setBusy(true);
    setMessage(null);
    const result = await apiCall<{ queued?: boolean }>(path, method, body);
    setBusy(false);
    if (!result.ok) {
      setMessage({ ok: false, text: result.error ?? "Mislukt" });
      return;
    }
    const queuedText =
      result.data && result.data.queued === false ? "Al ingepland (zelfde minuut)." : doneMessage;
    if (queuedText) setMessage({ ok: true, text: queuedText });
    startTransition(() => (redirectTo ? router.push(redirectTo) : router.refresh()));
  }

  return (
    <span className="action">
      <button type="button" className={variant} onClick={run} disabled={busy || pending}>
        {busy ? busyLabel : label}
      </button>
      {message && (
        <span role={message.ok ? "status" : "alert"} className={message.ok ? "ok-text" : "error"}>
          {message.text}
        </span>
      )}
    </span>
  );
}
