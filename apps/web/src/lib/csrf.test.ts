import { describe, expect, it } from "vitest";
import { rejectCrossSite } from "./csrf.js";

const APP = "https://prijzen.example.be";
const req = (
  method: string,
  headers: Record<string, string>,
  url = `${APP}/api/push/subscription`,
) => new Request(url, { method, headers, ...(method === "GET" ? {} : { body: "{}" }) });

describe("rejectCrossSite", () => {
  it("allows safe methods without Origin", () => {
    expect(rejectCrossSite(req("GET", {}), APP)).toBeNull();
  });

  it("allows same-origin JSON mutations", () => {
    const r = req("POST", { origin: APP, "content-type": "application/json" });
    expect(rejectCrossSite(r, APP)).toBeNull();
  });

  it("rejects mutations without or with a foreign Origin", () => {
    expect(rejectCrossSite(req("POST", { "content-type": "application/json" }), APP)?.status).toBe(
      403,
    );
    const foreign = req("POST", {
      origin: "https://evil.example",
      "content-type": "application/json",
    });
    expect(rejectCrossSite(foreign, APP)?.status).toBe(403);
  });

  it("rejects form-encoded bodies (a cross-site form cannot send JSON)", () => {
    const r = req("POST", { origin: APP, "content-type": "application/x-www-form-urlencoded" });
    expect(rejectCrossSite(r, APP)?.status).toBe(415);
  });
});
