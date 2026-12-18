import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

// Evaluates public/sw.js against a fake ServiceWorkerGlobalScope.
type Listener = (event: Record<string, unknown>) => void;

function loadWorker(
  windows: Array<{
    url: string;
    focus: () => unknown;
    navigate: (u: string) => unknown;
    postMessage?: (m: unknown) => void;
  }> = [],
) {
  const listeners = new Map<string, Listener>();
  const showNotification = vi.fn(async () => undefined);
  const openWindow = vi.fn(async () => null);
  const self = {
    location: { origin: "https://app.example" },
    registration: { showNotification },
    clients: {
      matchAll: vi.fn(async () => windows),
      openWindow,
      claim: vi.fn(async () => undefined),
    },
    skipWaiting: vi.fn(),
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
  };
  runInNewContext(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), { self, URL });
  const dispatch = async (type: string, extra: Record<string, unknown>) => {
    let pending: Promise<unknown> = Promise.resolve();
    listeners.get(type)!({ ...extra, waitUntil: (p: Promise<unknown>) => (pending = p) });
    await pending;
  };
  return { dispatch, showNotification, openWindow };
}

const pushEvent = (payload: unknown) => ({
  data: { json: () => payload, text: () => String(payload) },
});
const clickEvent = (url: unknown) => ({ notification: { close: vi.fn(), data: { url } } });

describe("service worker", () => {
  it("shows a notification from a minimal payload", async () => {
    const sw = loadWorker();
    await sw.dispatch(
      "push",
      pushEvent({ title: "Prijsdaling", body: "€ 99,00", url: "/alerts?alert=a1", tag: "a1" }),
    );
    expect(sw.showNotification).toHaveBeenCalledWith(
      "Prijsdaling",
      expect.objectContaining({ body: "€ 99,00", tag: "a1", data: { url: "/alerts?alert=a1" } }),
    );
  });

  it("never keeps external or protocol-relative URLs from the payload", async () => {
    const sw = loadWorker();
    for (const url of [
      "https://evil.example/x",
      "//evil.example",
      "/\\evil.example",
      "javascript:alert(1)",
    ]) {
      await sw.dispatch("push", pushEvent({ title: "x", url }));
    }
    for (const call of sw.showNotification.mock.calls as unknown as Array<
      [string, { data: { url: string } }]
    >) {
      expect(call[1].data.url).toBe("/alerts");
    }
  });

  it("falls back to defaults on a non-JSON payload", async () => {
    const sw = loadWorker();
    await sw.dispatch("push", {
      data: {
        json: () => {
          throw new Error("no json");
        },
        text: () => "hallo",
      },
    });
    expect(sw.showNotification).toHaveBeenCalledWith(
      "PriceWatch",
      expect.objectContaining({ body: "hallo" }),
    );
  });

  it("focuses an open app window on click, otherwise opens one", async () => {
    const focus = vi.fn();
    const navigate = vi.fn();
    const open = loadWorker([{ url: "https://app.example/meldingen", focus, navigate }]);
    await open.dispatch("notificationclick", clickEvent("/alerts?alert=a1"));
    expect(navigate).toHaveBeenCalledWith("https://app.example/alerts?alert=a1");
    expect(focus).toHaveBeenCalled();
    expect(open.openWindow).not.toHaveBeenCalled();

    const none = loadWorker([{ url: "https://other.example/", focus, navigate }]);
    await none.dispatch("notificationclick", clickEvent("https://evil.example"));
    expect(none.openWindow).toHaveBeenCalledWith("https://app.example/alerts");
  });

  it("asks open pages to re-register on pushsubscriptionchange", async () => {
    const postMessage = vi.fn();
    const sw = loadWorker([
      { url: "https://app.example/", focus: vi.fn(), navigate: vi.fn(), postMessage },
    ]);
    await sw.dispatch("pushsubscriptionchange", {});
    expect(postMessage).toHaveBeenCalledWith({ type: "pushsubscriptionchange" });
  });
});
