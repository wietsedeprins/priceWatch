"use client";

import { useCallback, useEffect, useState } from "react";

type State = "loading" | "unsupported" | "denied" | "off" | "on";

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4))
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

const json = (body: unknown) => ({
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/** Push notifications on this device: register the service worker, subscribe, test. */
export function PushControls({ pushConfigured }: { pushConfigured: boolean }) {
  const [state, setState] = useState<State>("loading");
  const [message, setMessage] = useState<string | null>(null);

  const register = useCallback(async (registration: ServiceWorkerRegistration) => {
    const keyRes = await fetch("/api/push/public-key");
    if (!keyRes.ok) throw new Error("Pushmeldingen zijn niet geconfigureerd op de server.");
    const { publicKey } = (await keyRes.json()) as { publicKey: string };
    const subscription =
      (await registration.pushManager.getSubscription()) ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      }));
    const res = await fetch("/api/push/subscription", {
      method: "POST",
      ...json(subscription.toJSON()),
    });
    if (!res.ok) throw new Error("Dit toestel kon niet geregistreerd worden.");
  }, []);

  useEffect(() => {
    if (
      !("serviceWorker" in navigator) ||
      !("PushManager" in window) ||
      !("Notification" in window)
    ) {
      setState("unsupported");
      return;
    }
    let cancelled = false;
    void (async () => {
      const registration = await navigator.serviceWorker.register("/sw.js", {
        scope: "/",
        updateViaCache: "none",
      });
      const sub = await registration.pushManager.getSubscription();
      if (cancelled) return;
      if (Notification.permission === "denied") setState("denied");
      else setState(sub ? "on" : "off");
    })().catch(() => {
      // Registration can be refused (private mode, untrusted certificate, browser policy):
      // push is then not available on this device instead of an unhandled rejection.
      if (!cancelled) setState("unsupported");
    });
    // The browser rotated the subscription: register the new one with the server.
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === "pushsubscriptionchange") {
        void navigator.serviceWorker.ready.then(register).catch(() => setState("off"));
      }
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => {
      cancelled = true;
      navigator.serviceWorker.removeEventListener("message", onMessage);
    };
  }, [register]);

  async function enable() {
    setMessage(null);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setState(permission === "denied" ? "denied" : "off");
        return;
      }
      await register(await navigator.serviceWorker.ready);
      setState("on");
      setMessage("Pushmeldingen staan aan op dit toestel.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Inschakelen mislukt.");
    }
  }

  async function disable() {
    setMessage(null);
    const registration = await navigator.serviceWorker.ready;
    const sub = await registration.pushManager.getSubscription();
    if (sub) {
      await fetch("/api/push/subscription", {
        method: "DELETE",
        ...json({ endpoint: sub.endpoint }),
      });
      await sub.unsubscribe();
    }
    setState("off");
    setMessage("Pushmeldingen staan uit op dit toestel.");
  }

  async function test() {
    setMessage(null);
    const res = await fetch("/api/notifications/test", { method: "POST", ...json({}) });
    const body = (await res.json().catch(() => ({}))) as {
      queued?: boolean;
      error?: { message?: string };
    };
    if (!res.ok) setMessage(body.error?.message ?? "Testmelding mislukt.");
    else
      setMessage(
        body.queued
          ? "Testmelding verstuurd naar al je kanalen."
          : "Er is net al een testmelding verstuurd.",
      );
  }

  if (!pushConfigured)
    return <p className="muted">Pushmeldingen zijn niet geconfigureerd op de server.</p>;
  return (
    <div className="stack">
      {state === "unsupported" && (
        <p className="muted">
          Deze browser ondersteunt geen pushmeldingen. Op iPhone/iPad: voeg PriceWatch eerst toe aan
          het beginscherm.
        </p>
      )}
      {state === "denied" && (
        <p className="muted">
          Meldingen zijn geblokkeerd in de browserinstellingen voor deze site.
        </p>
      )}
      {state === "off" && (
        <button onClick={enable}>Pushmeldingen inschakelen op dit toestel</button>
      )}
      {state === "on" && (
        <button className="secondary" onClick={disable}>
          Pushmeldingen uitschakelen op dit toestel
        </button>
      )}
      <button className="secondary" onClick={test}>
        Testmelding sturen
      </button>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
