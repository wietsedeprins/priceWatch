/* PriceWatch service worker: Web Push notifications and notification clicks.
 * Payloads are minimal ({ title, body, url, tag, alertId }); only app-relative URLs open. */
"use strict";

const DEFAULT_URL = "/alerts";

/** Only same-origin, app-relative paths are opened (never a URL from the payload's host). */
function safePath(url) {
  if (
    typeof url !== "string" ||
    !url.startsWith("/") ||
    url.startsWith("//") ||
    url.includes("\\")
  ) {
    return DEFAULT_URL;
  }
  return url;
}

function parsePayload(event) {
  try {
    return (event.data && event.data.json()) || {};
  } catch {
    return { body: event.data ? event.data.text() : "" };
  }
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  const payload = parsePayload(event);
  event.waitUntil(
    self.registration.showNotification(String(payload.title || "PriceWatch").slice(0, 120), {
      body: String(payload.body || "Nieuwe prijsalert").slice(0, 240),
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-96.png",
      tag: String(payload.tag || payload.alertId || "pricewatch-alert"),
      renotify: true,
      lang: "nl",
      data: { url: safePath(payload.url) },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(
    safePath(event.notification.data && event.notification.data.url),
    self.location.origin,
  ).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      // Reuse an open PriceWatch window when there is one.
      for (const client of windows) {
        if (new URL(client.url).origin === self.location.origin && "focus" in client) {
          if ("navigate" in client) client.navigate(target);
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});

// The browser replaced the subscription: ask an open page to register the new one
// (the service worker has no session; the page does).
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    self.clients.matchAll({ type: "window" }).then((windows) => {
      for (const client of windows) client.postMessage({ type: "pushsubscriptionchange" });
    }),
  );
});
